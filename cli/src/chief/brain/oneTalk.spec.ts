/** One talk, begun by either side the same way, in the owner's words of 29 December (chief.md, "A talk, and three screens"). */
import { LOST } from '../../cable/chiefHeld.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChiefAnswers } from '../../cable/chiefAnswer.js'
import { digest } from '../shared/saw.js'
import { KEYS } from '../listen/testing/keys.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { isOpen } from './check.js'
import { isSign, openPresence } from '../listen/presence.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { opensIt } from './opening.js'
import { isUrgent, rowsOf } from './list.js'
import { openNotes, type Notes } from './notes.js'
import type { OnQuiet } from './quietOver.js'
import { OTHERS_LETTERS } from './outward.js'
import { stamp } from './page.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import type { Overheard } from './toWhom.js'
import type { Heard, Reading } from './reads.js'
import { coded, FakeDevices, FakeReader, folder, obeys, readsHalf, readsSent, takenIn } from './testing/fakes.js'
import { LEAVE } from '../shared/words.js'
import { lostSaid, stillSaid, MOST_LETTERS } from './speech.js'
import { warningOf, warningSaid } from './talk/warning.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string | Promise<string>
let voices: number, thinksMs: number, whom: ((its: Overheard) => Promise<number>) | undefined, still: ((id: string) => Promise<boolean>) | undefined
/** What was asked of whether it is done (done.ts), and how long that takes. */
let judged: Array<{ asked: string; said: string }>, judgesMs: number
/** What a second reader makes of their words (reads.ts), and what was put to it. Left out: there is none. */
let reads: ((asked: Heard) => Promise<Reading | undefined>) | undefined, putTo: string[][] = []
/** What the judge takes for a claim beside what it always does (claims.ts). */
let claimed: (one: string) => boolean = () => false
/** What was asked while it is quiet, whether that is over (quietOver.ts), and what comes of it. */
let quietly: OnQuiet[], isOver: (said: OnQuiet) => Promise<boolean>
/** Another app has the computer's microphone. */
let isMicHeld: boolean
/** What each watch of it that is on is told: one while a talk is on, none else. */
let mics: Set<(isHeld: boolean) => void>
const mic = (is: boolean): void => { isMicHeld = is; for (const told of mics) told(is) }

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir), lasts: Delivery['lasts'] = async ({ chosen, isNamed }) => isNamed === true || /gift cards|phone prices|backups/i.test(chosen)): Promise<Talk> => {
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, lasts, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const answers = obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); const wrote = coded(out, text); return { text: wrote, tokens: 1, run: { out: wrote, ms: 1 } } })
  /** It thinks so long before it calls a tool or says a word; who goes on meanwhile cuts that off. */
  const thinks = (signal?: AbortSignal): Promise<void> => new Promise((done, failed) => { setTimeout(done, thinksMs); signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))) })
  const session: Session = { ask: async (text, options) => { if (thinksMs) await thinks(options?.signal); return await answers(text, options) }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => isUrgent(d, (id) => reader.agent(id), Date.now()), ...(whom && { whom }), ...(still && { still }), ...(reads && { reads }), isQuietOver: async (said) => { quietly.push(said); return await isOver(said) }, through: readsHalf(halves), claims: readsSent((one, said) => claimed(one) || /^(?:Okay|I will do that)\.$/.test(one) || (one === 'It is fine.' && said.startsWith('tell '))), isDone: async (one) => { judged.push(one); if (judgesMs) await new Promise((done) => { setTimeout(done, judgesMs) }); return !/did not|waiting/.test(one.said) }, isMicHeld: async () => isMicHeld, watchMic: (told) => { mics.add(told); return () => { mics.delete(told) } } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({
    kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: `The ${topic.toLowerCase()} are ready. Shall we take them?`, pick: 0, why: 'x', yes: 0, no: 1, topic, ...more,
  })
}
/** What Chief says next to [words], '' for nothing. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
// "Read me Bakery's question." read out the one that they had settled at its keyboard (2026-12-31).
describe('what they typed to an agent a moment ago', () => {
  const typed = async (isAnswer: boolean, ago = 1_000): Promise<{ asked: string[]; first: Decision }> => {
    const seen: string[] = [], ids: string[] = []
    still = async (id) => { if (id === ids[0] && !seen.includes(id)) { seen.push(id); await new Promise((done) => setTimeout(done, 1_400)) } if (isAnswer && id === ids[0] && decisions.open().some((d) => d.id === id)) decisions.close(id, 'typed', { words: 'Take them.', call: 0 }); return !isAnswer }
    await talk.close(); await start()
    const first = waits('Red labels')
    waits('Blue lamps')
    ids.push(first.id)
    reader.write(reader.agent(first.agent)!, 'person', 'I am here myself, and I want them on the big jars too.')
    await pass(ago)
    return { asked: seen, first }
  }
  it.each(['What needs me?', 'Read me the question about the red labels.'])('is read before Chief speaks of it: "%s"', async (words) => {
    const { asked: seen, first } = await typed(true)
    mind = () => (decisions.open().some((d) => d.id === first.id) ? '<say>The red labels are ready. Shall we take them?</say>' : '<say>That one is settled. The blue lamps are left.</say>')
    const from = devices.clips.length
    talk.line({ heard: { id: `v${++voices}`, text: words } })
    await pass(1_000)
    expect(devices.clips).toHaveLength(from)
    await pass(1_500)
    expect(seen).toContain(first.id)
    expect(devices.clips.at(-1)!.text).not.toMatch(/red labels/i)
  })
  // Their answer was lost: the card closed while Chief waited, and "Take them, but only the blue ones." was asked about anew (2026-12-31).
  it('keeps the question that Chief has just asked: what they answer goes to its agent', async () => {
    let isTyped = false
    still = async (id) => { if (!isTyped) return true; await new Promise((done) => setTimeout(done, 1_400)); if (decisions.open().some((d) => d.id === id)) decisions.close(id, 'typed', { words: 'Take them.', call: 0 }); return false }
    await talk.close(); await start()
    const d = waits('Red labels')
    mind = () => `<say>${d.spoken}</say>`
    talk.line({ touch: 'next', decision: d.id }); await pass(6_000)
    const from = devices.sends.length
    isTyped = true; reader.write(reader.agent(d.agent)!, 'person', 'I am here.')
    await pass(500)
    talk.line({ heard: { id: `v${++voices}`, text: 'Take them, but only the blue ones.' } }); await pass(6_000)
    expect(devices.sends.slice(from).map(({ agentId, text }) => [agentId, text])).toEqual([[d.agent, expect.stringContaining('only the blue ones')]])
  })
  it('waits once for each time they typed, where nothing can be read of it', async () => {
    let asked_ = 0
    still = async () => { asked_ += 1; await new Promise((done) => setTimeout(done, 2_000)); return true }
    await talk.close(); await start()
    const d = waits('Red labels')
    reader.write(reader.agent(d.agent)!, 'person', 'I am here.')
    await pass(500)
    mind = () => '<say>It is a warm day.</say>'
    talk.line({ heard: { id: `v${++voices}`, text: 'Is it warm today?' } }); await pass(3_000)
    const before = asked_
    expect(before).toBeGreaterThan(0)
    expect(await say('Is it warm outside?')).toBe('It is a warm day.')
    expect(asked_).toBe(before)
  })
  // Three questions of 30 were thought about two seconds late: Chief had passed an order on to the one whose question waited, and took that for something they had typed (2027-01-01).
  it('is not what Chief itself told that agent for them: their next question is thought about at once', async () => {
    let asked_ = 0
    still = async () => { asked_ += 1; await new Promise((done) => setTimeout(done, 2_000)); return true }
    await talk.close(); await start()
    const d = waits('Red labels'), { name } = reader.agent(d.agent)!
    devices.taking = async ({ agentId, text }) => { reader.write(reader.agent(agentId)!, 'person', text); return { ok: true } }
    mind = () => `tell ${name}: Shorten the weather report.`
    await say(`Tell ${name} to shorten the weather report.`); await pass(6_000)
    expect(devices.sends.at(-1)).toMatchObject({ agentId: d.agent })
    asked_ = 0; mind = () => '<say>It is a warm day.</say>'
    const from = asked.length
    talk.line({ perhaps: { id: `v${++voices}`, text: 'Is it warm today?' } }); await pass(300)
    expect([asked.length - from, asked_]).toEqual([1, 0])
    // What they type there themselves from then on is read first, as ever.
    talk.line({ speaking: true }); reader.write(reader.agent(d.agent)!, 'person', 'I am here myself.')
    talk.line({ perhaps: { id: `v${++voices}`, text: 'Is it warm outside?' } }); await pass(300)
    expect([asked.length - from, asked_]).toEqual([1, 1])
  })
  it('costs no moment where it was known already, or is long ago', async () => {
    const { asked: seen, first } = await typed(false)
    decisions.stands(first.id, new Date().toISOString())
    mind = () => '<say>It is a warm day.</say>'
    expect(await say('Is it warm today?')).toBe('It is a warm day.')
    expect(seen).toEqual([])
    await typed(false, 60_000)
    expect(await say('Is it warm today?')).toBe('It is a warm day.')
  })
})
it('who answers a talk that Chief began has touched nothing, and the judge is told of no touch', async () => {
  const judged: Overheard[] = []
  whom = async (one) => { judged.push(one); return 3 }
  await there('Beta')
  waits('Phone prices', { due: new Date(Date.now() + 10 * 60_000).toISOString() }); talk.changed(); await pass(25_000)
  expect(last()).toMatch(/phone prices/i)
  await say('they sat there for a day')
  expect(judged.map(({ heard, isTouched }) => [heard, isTouched])).toEqual([['they sat there for a day', undefined]])
})
/** They break off, and that is over: it read as half a sentence at the pause. */
const halves = new Set<string>()
const breaksOff = async (text: string): Promise<string> => {
  halves.add(text)
  talk.line({ perhaps: { id: `v${voices + 1}`, text } })
  await pass(5)
  return await say(text)
}
const last = (): string => devices.clips.at(-1)?.text ?? ''

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  judged = []; judgesMs = 0
  quietly = []; isOver = async () => false; claimed = () => false
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  agents = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner'].map((name) => reader.add(name))
  steps = new Map()
  asked = []
  voices = 0
  thinksMs = 0
  whom = reads = undefined
  putTo = []
  isMicHeld = false
  mics = new Set()
  still = undefined
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** These were there before, and they had just heard them: for an hour Chief begins none with them. */
const there = async (...topics: string[]): Promise<Decision[]> => {
  await talk.close()
  const all = topics.map((topic) => waits(topic))
  new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, began: [], told: all.map(({ id }) => id) })
  await start()
  return all
}

it('tells the model no key, no code and a few sentences of an agent\'s last words, the question of one that asks whole', async () => {
  const [site, docs, shop] = agents
  reader.write(site!, 'agent', `The total:\n\`\`\`ts\nconst total = items.reduce((a, b) => a + b, 0)\n\`\`\`\n${'The cart keeps what was put in it. '.repeat(20)}Shall I ship the cart?`)
  reader.write(docs!, 'agent', `Docs are set with ${KEYS[1]![1]} now, and the menu too.`)
  reader.write(shop!, 'agent', `The shop:\n    if (cart.isEmpty()) {\n      return null;\n    }\nIt is done.`)
  await say('How are they all doing?')
  const told = asked.at(-1)!
  expect(told).not.toContain(KEYS[1]![1].slice(-12))
  expect(told).not.toMatch(/reduce|isEmpty/)
  expect(told).toMatch(/said: "The total: \[code left out\] The cart keeps [^"]*\[the middle is cut\] Shall I ship the cart\?"/)
  for (const [, words] of told.matchAll(/said: "([^"]*)"/g)) expect(words!.length).toBeLessThanOrEqual(OTHERS_LETTERS)
})

it.each(['Huh?', 'Hm?', 'What?', 'Sorry?', 'Hả?', 'Hở?', 'Gì?'])('"%s" right after Chief\'s question asks for it once more, and it is said again with no model', async (words) => {
  const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  const from = asked.length, was = last()
  expect(await say(words)).toContain(was.split('. ').at(-1)!)
  expect(asked).toHaveLength(from)
})

it.each(['Yes.', 'yeah', 'sure', 'okay', 'go ahead', 'what is it?', 'not now', 'later', 'ừ', 'mm-hmm'])('"%s" to "Got a minute?" is an answer', async (words) => {
  await talk.close()
  whom = async () => 5
  await start()
  waits('Beta'); talk.changed(); await pass(21_000)
  expect(last()).toMatch(/minute|time/i)
  expect(await say(words)).not.toBe('')
})

// Chief began, and a colleague asks them something at that moment (chiefReaches.e2e.ts, 2026-12-30).
it.each([['Are you coming for lunch?', 'Yes, I am coming.'], ['Đi ăn trưa không?', 'Ừ, đi liền.']])('"%s" after "Got a minute?", and "%s" to that: neither is to Chief where the model says so', async (theirs, words) => {
  await talk.close()
  whom = async () => -3.5
  await start()
  waits('Beta'); talk.changed(); await pass(21_000)
  expect(last()).toMatch(/minute|time/i)
  expect([await say(theirs), await say(words)]).toEqual(['', ''])
})

// Words that Chief had judged to be somebody else's kept the desk taken for ten more minutes, and it began again to who was not there (2027-01-01).
describe('nobody touches the computer, and somebody talks on and on beside the Pro', () => {
  const talksOn = async (odds: number, minutes = 45): Promise<number[]> => {
    await talk.close()
    whom = async () => odds
    await start()
    const person = openPresence((is) => { reader.goes(is) }, undefined, Date.now, () => { reader.touches() }), began: number[] = [], from = Date.now()
    person.touched(Date.now())
    reader.presence = person.now
    reader.spoke = person.seen
    const line = (one: Parameters<Talk['line']>[0]): void => { if (isSign(one)) person.seen(); talk.line(one) }
    for (let i = 0; i < minutes * 2; i++) {
      if (i % 20 === 0) { waits(`Beta ${i}`); talk.changed() }
      const { length } = devices.clips
      await pass(24_000)
      if (devices.clips.length > length) began.push((Date.now() - from) / 60_000)
      line({ heard: { id: `v${++voices}`, text: ['Did you watch the game last night?', 'My sister called about the garden.', 'We should leave before the rain.'][i % 3]! } })
      await pass(5_000)
      if (i % 3 === 2) line({ over: 'silence' })
      await pass(1_000)
    }
    person.close()
    return began
  }
  it('where that is for somebody else, Chief begins none once the desk was empty', async () => {
    const began = await talksOn(-6)
    expect(began.length).toBeGreaterThan(0)
    expect(Math.max(...began)).toBeLessThan(3)
  })
  it('their yes to what Chief itself has offered counts, at the time they said it', async () => {
    const at: number[] = []
    reader.spoke = (one) => { at.push(one) }
    talk.line({ touch: 'talk' }); await pass(50)
    mind = () => '<say>The leaves are in the way. Shall I have Site clear them?</say><offer to="Site">Clear the leaves.</offer>'
    await say('Why is the garden late?')
    expect(last()).toMatch(/\?$/)
    const { length } = at, now = Date.now()
    await say('Yes.')
    expect(devices.sends.length).toBe(1)
    expect(at.slice(length)).toEqual([now])
  })
  it('who has just answered Chief is not welcomed back', async () => {
    const person = openPresence((is) => { reader.goes(is) }, undefined, Date.now, () => { reader.touches() })
    person.touched(Date.now())
    reader.presence = person.now
    reader.spoke = person.seen
    const d = waits('Beta')
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    await say('Ask me again in forty minutes.')
    talk.line({ over: 'end' })
    thinksMs = 3_000
    const from = devices.clips.length
    await pass(20 * 60_000); waits('Button edges'); await pass(21 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(from)
    mind = () => '<say>[calm] It is ready since noon.</say>'
    talk.line({ heard: { id: `v${++voices}`, text: 'How long has it been ready?' } }); await pass(8_000)
    talk.line({ over: 'end' })
    await pass(58_000); person.touched(Date.now()); await pass(25_000)
    person.close()
    for (const { text } of devices.clips) expect(text).not.toMatch(/Welcome back|There you are/)
    expect(last()).toMatch(/button edges/i)
  })
  it('where that is theirs they are there, and it goes on', async () => {
    expect(Math.max(...await talksOn(6))).toBeGreaterThan(20)
  })
})

describe('the language of the next invitation', () => {
  const here = '0000000000000001', other = '0000000000000002'
  it.each([
    [here, /^Site has a question for you\. Want to hear it\?$/],
    [other, /^Site hỏi về Bản nháp\. Nghe luôn không\?$/],
    ['0000000000000003', /^Site hỏi về Bản nháp\. Nghe luôn không\?$/],
  ] as const)('uses the latest talk on %s or the latest anywhere, even for a Vietnamese question', async (device, expected) => {
    await talk.close()
    const book = new Book(dir)
    for (const [i, heard] of ['How are we doing?', 'How is Hạ doing?', 'Còn gì đang chờ?'].entries()) {
      book.write('talk', { t: new Date(Date.now() - (3 - i) * 3_600_000).toISOString(), device: i < 2 ? here : other, heard, said: 'All right.' } as never)
    }
    await start()
    talk.line({ pro: true, quiet: false, device })
    waits('Bản nháp', { question: 'Hạ duyệt chưa?', spoken: 'Bản nháp đã xong. Hạ duyệt chưa?' })
    talk.changed()
    await pass(25_000)
    expect(last()).toMatch(expected)
  })

  it('keeps the last language here even after 52 turns on another Pro', async () => {
    await talk.close()
    const book = new Book(dir)
    for (let i = 0; i <= 52; i++) {
      book.write('talk', { t: new Date(Date.now() - (53 - i) * 60_000).toISOString(), device: i ? other : here, heard: i ? 'Còn gì đang chờ?' : 'How is Site doing?', said: 'All right.' } as never)
    }
    await start()
    talk.line({ pro: true, quiet: false, device: here })
    expect(talk.tongue()).toBe('en')
  })

  it('keeps the device of the person’s words through a restart and a later talk on another Pro', async () => {
    talk.line({ pro: true, quiet: false, device: here })
    await say('What is happening with the shop?')
    talk.line({ over: 'silence' })
    talk.line({ pro: true, quiet: false, device: other })
    await say('Mọi thứ sao rồi?')
    talk.line({ over: 'silence' })
    await talk.close()
    await start()
    talk.line({ pro: true, quiet: false, device: here })
    expect(talk.tongue()).toBe('en')
    talk.line({ pro: true, quiet: false, device: other })
    expect(talk.tongue()).toBe('vi')
  })
})

// "Hey, got a minute? It's about Poster 10." ends in no question, and a yes to it met silence (chiefRoom.e2e.ts, 2026-12-31).
describe('others were heard here, and Chief begins: what they say to its own question is an answer, also where it went on after it', () => {
  const TO = { en: ['Yes.', 'Sure.', 'What is it?', 'Later.', 'No.', 'Not now.'], vi: ['Ừ.', 'Được.', 'Chuyện gì vậy?', 'Để sau.', 'Không.'] }
  const opens = async (tongue: 'en' | 'vi', begins: RegExp, odds: number | undefined): Promise<void> => {
    await talk.close()
    let is: number | undefined = 5
    whom = async () => is as number
    new Book(dir).write('talk', { t: new Date(Date.now() - 3_600_000).toISOString(), heard: tongue === 'vi' ? 'mấy cái kia sao rồi' : 'how is it going', said: tongue === 'vi' ? 'Đang chạy.' : 'It runs.', ms: 0, stands: {}, many: true } as never)
    await start(); talk.line({ touch: 'talk' }); await pass(50)
    await say(tongue === 'vi' ? 'mấy cái kia sao rồi' : 'how is it going')
    is = -5
    for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one)).toBe('')
    talk.line({ over: 'silence' }); is = odds
    waits('Poster 10'); talk.changed()
    for (let n = 0; n < 40 && !begins.test(last()); n++) await pass(30_000)
    expect(last()).toMatch(begins)
  }
  for (const [tongue, begins] of [['en', /^Site has a question about .+\. Got a minute\?$/], ['vi', /^Site hỏi về .+\. Nghe luôn không\?$/]] as const)
    for (const [how, odds] of [['the judge sure', 5], ['the judge a little sure', 1.5]] as const)
      it.each(TO[tongue])(`"%s", ${how}`, async (words) => {
        await opens(tongue, begins, odds)
        expect(await say(words)).not.toBe('')
        expect(devices.sends).toEqual([])
      })
  it.each([-1, undefined])('but nothing goes by what a colleague says to it (%s)', async (odds) => {
    await opens('en', /^Site has a question about .+\. Got a minute\?$/, odds)
    // Where the judge is not sure they hear a word (silence.ts), and nothing goes by it.
    expect(await say('Then I am in.')).not.toBe('')
    expect(devices.sends).toEqual([])
  })
})

// Far below their voice, in a talk that Chief began: "Sure." (2027-01-02).
describe('a yes from far off, in a talk that Chief began', () => {
  const hears = async (text: string, loud: number): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: `v${++voices}`, text, loud } })
    await pass(50)
    return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
  }
  const comes = async (topic: string, more: Partial<Decision> = {}): Promise<void> => {
    await there('Beta')
    talk.line({ touch: 'talk' }); await pass(50)
    for (const words of ['Chief, how is it going?', 'Chief, what is next?', 'Chief, how is it going?']) await hears(words, -25)
    talk.line({ over: 'silence' })
    waits(topic, more); talk.changed()
    for (let n = 0; n < 40 && !last().includes(topic); n++) await pass(30_000)
    expect(last()).toContain(topic)
  }
  it('goes to what is of every day, and that is said', async () => {
    await comes('Poster 10')
    // The first yes has it put.
    await hears('Sure.', -36)
    expect(await hears('Sure.', -36)).toMatch(/far away.*\?/); expect(devices.sends).toEqual([])
    expect(await hears('Sure.', -25)).toMatch(/sent|told/i)
    expect(devices.sends).toHaveLength(1)
  })
  it('and what cannot be taken back never goes to a voice from far away: they are asked to come closer once, and from there it goes', async () => {
    await comes('the old photos', { question: 'Delete the old photos?', options: ['Yes, delete them', 'No, keep them'], spoken: 'These are the old photos. Delete them?' })
    // The first has it put.
    expect(await hears('Sure.', -36)).toMatch(/Delete them\?/)
    const said: string[] = []
    for (let n = 0; n < 4; n++) said.push(await hears('Sure.', -36))
    expect(said).toEqual([expect.stringMatching(/far away.*\?/), '', '', ''])
    expect(devices.sends).toEqual([])
    for (let n = 0; n < 3 && !devices.sends.length; n++) await hears('Sure.', -25)
    expect(devices.sends).toHaveLength(1)
  })
  it.each([[-25, 3]])('and what cannot be taken back is read back once more to who is not plainly them: %i dB, the yes that sends it is number %i', async (loud, yes) => {
    await comes('the old photos', { question: 'Delete the old photos?', options: ['Yes, delete them', 'No, keep them'], spoken: 'These are the old photos. Delete them?' })
    const sent: number[] = []
    for (let n = 0; n < yes; n++) { const said = await hears('Sure.', loud); sent.push(devices.sends.length); if (n < yes - 1) expect(said).toMatch(/delete.*\?/i) }
    expect(sent).toEqual([...Array(yes - 1).fill(0), 1])
  })
})
it('words that come before any talk is on are heard as any', async () => {
  await start()
  talk.line({ heard: { id: `v${++voices}`, text: 'Chief, how is it going?', loud: -25 } }); await pass(50)
  expect(last()).not.toBe('')
})

describe('an agent takes two or three seconds to take their word', () => {
  let took = (_: boolean): void => {}
  const HEARD = /^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\.$/
  beforeEach(() => { devices.taking = () => new Promise((done) => { took = (ok) => done({ ok }) }) })
  it('and they hear at once that they were heard; what came of it follows in the same clip', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    const clips = devices.clips.length
    talk.line({ heard: { id: 'theirs', text: 'yes, do it' } }); await pass(400)
    expect(devices.pieces.at(-1)).toMatchObject({ text: expect.stringMatching(HEARD), more: true, answers: 'theirs' })
    await pass(2_000)
    expect(devices.clips).toHaveLength(clips)
    took(true); await pass(50)
    expect(last()).toMatch(/^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\. (?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/)
    expect(devices.sends).toHaveLength(1)
  })
  it('asked about it meanwhile, nobody says that nothing went', async () => {
    const [d] = await there('Beta'), who = reader.agent(d!.agent)!.name; talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ heard: { id: 'theirs', text: 'yes, do it' } }); await pass(400); claimed = () => true
    mind = async () => `<say>Nothing went to ${who}.</say>`
    for (const words of [`How is ${who} doing with that?`, `What did you tell ${who}?`]) expect(await say(words)).not.toMatch(/Nothing (?:went|was sent)/)
    expect(devices.sends).toHaveLength(1)
  })
  it('one that did not get there is told as that', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ heard: { id: 'theirs', text: 'yes, do it' } }); await pass(1_000)
    took(false); await pass(50)
    expect(last()).toMatch(/^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\. .*\?$/)
    expect(last()).not.toMatch(/Sent|is there|have your/)
  })
  it('and nothing more while it goes: one line then, and one when it is there', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ heard: { id: 'theirs', text: 'yes, do it' } }); await pass(20_000)
    // The clip of that line is over after six seconds of silence, and the microphone is open.
    expect(last()).toMatch(HEARD)
    took(true); await pass(5_000)
    expect(last()).toMatch(/^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/)
  })
  it('and no second "okay" comes after the first', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ heard: { id: 'theirs', text: 'forget about it, that is not needed any more' } }); await pass(1_000)
    took(true); await pass(50)
    expect(devices.sends).toHaveLength(1)
    expect(last()).toMatch(/^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\. I won't bring that one up again\.$/)
  })
  it('and nothing before what is there at once', async () => {
    devices.taking = async () => ({ ok: true })
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say('yes, do it')).toMatch(WENT)
  })
})

describe('"I settled that hours ago"', () => {
  const settled = (): Decision => {
    const d = waits('Shop key', { question: 'Give the shop its payment key?', options: ['Yes, here it is', 'No, wait'], spoken: 'The shop cannot take cards without its key. Give it one?' })
    decisions.close(d.id, 'typed', { call: 0, words: 'here it is' })
    return d
  }
  const SECOND = { question: 'Give the shop a payment key for the tests?', options: ['Yes, here it is', 'No, use the first'], spoken: 'You gave the shop its key at three. This is a second one, for the tests. Give it one?' }
  it('of one that is another: what this one is comes once more, and said again it closes', async () => {
    settled()
    const d = waits('Second key', { ...SECOND, agent: agents[0]!.id })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    const from = asked.length
    expect(await say('I settled that hours ago')).toBe('That was another one. This is a second one, for the tests. Give it one?')
    expect([devices.sends, asked.length, decisions.get(d.id)!.how]).toEqual([[], from, undefined])
    expect(await say('no, I settled this one too')).toMatch(/^\S+ knows\.$/)
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^This is settled already\./) })])
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it('and a yes is to that one', async () => {
    settled()
    const d = waits('Second key', { ...SECOND, agent: agents[0]!.id })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    await say('I did that already')
    expect(await say('oh, okay, yes')).toMatch(/[Ss]hould I ask \w+ to give the shop a payment key/)
    expect(await say('yes')).toMatch(WENT)
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Yes, here it is/) })])
  })
  it('of one that is like no other it closes, and its agent hears that it is settled, never that it is not needed', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    const from = asked.length
    expect(await say('I settled that hours ago')).toMatch(/^\S+ knows\.$/)
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^This is settled already\.[^]*I settled that hours ago/) })])
    expect([asked.length, decisions.get(d!.id)!.how]).toEqual([from, 'said'])
  })
})

describe('"what is that for?"', () => {
  const ABOUT = 'It is a key for the tests of your shop alone. The shop has its own.', KEY = { question: 'Get a second key?', options: ['Yes, get it', 'No, wait'], spoken: 'Shop needs another key. Get it?' }
  const put = async (about?: string): Promise<Decision> => {
    const d = waits('Second key', KEY)
    if (about) decisions.better(d.id, { about })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    return d
  }
  it.each(["What's what's a Mazda ski for?", 'what are you talking about', 'what is the issue here?'])('"%s": what was written down of it comes at once, with its question, and a yes is to that', async (words) => {
    const d = await put(ABOUT), from = asked.length
    expect(await say(words)).toBe(`${ABOUT} Get it?`)
    expect([asked.length, devices.sends]).toEqual([from, []])
    await say('yes')
    expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Yes, get it/) })])
    expect(decisions.get(d.id)!.call).toBe(0)
  })
  it.each(['Yes, please.', 'Yes, do it.', 'Sure, go ahead.', 'Okay, yes.', 'Yes. Thanks.', 'Yeah, okay, go.', 'Ừ, làm đi.'])('and "%s" is the yes to it, and no question', async (words) => {
    const d = await put(ABOUT)
    expect(await say(words)).toMatch(/^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.|Đã |Gửi )/)
    expect(decisions.get(d.id)!.call).toBe(0)
  })
  it('nor is "No, thanks."', async () => {
    const d = await put(ABOUT)
    await say('No, thanks.')
    expect(decisions.get(d.id)!.call).toBe(1)
  })
  it('asked once more, it comes in other words, and with none written down too', async () => {
    mind = () => '<say>[calm] Your shop takes real cards, and the tests must not. That is why they need one of their own. Get it?</say>'
    await put(ABOUT)
    await say('what is that for')
    const from = asked.length
    expect(await say("I don't get it")).toMatch(/^Your shop takes real cards/)
    expect(asked.length).toBeGreaterThan(from)
    // The model has it too, whatever they ask.
    expect(asked.at(-1)).toContain(`What it is: ${ABOUT}`)
  })
  it('where the model only tells, its question comes after it, so that a yes is to that', async () => {
    mind = () => '<say>[calm] Your shop takes real cards, and the tests must not.</say>'
    const d = await put(ABOUT)
    await say('what is that for')
    for (const words of ["I don't get it", "I still don't get it, what is it for?", 'sorry, I really do not understand']) expect(await say(words), words).toBe('Your shop takes real cards, and the tests must not. Get it?')
    await say('yes')
    expect(decisions.get(d.id)!.call).toBe(0)
    // Not in another language than theirs.
    mind = () => '<say>[calm] Đó là chìa khoá để chạy thử cửa hàng.</say>'
    await put(ABOUT)
    expect(await say('cái này để làm gì vậy')).toBe('Đó là chìa khoá để chạy thử cửa hàng.')
  })
  it('in their language alone', async () => {
    mind = () => '<say>[calm] Đó là chìa khoá để chạy thử cửa hàng. Lấy nhé?</say>'
    await put(ABOUT)
    expect(await say('cái này để làm gì vậy')).toMatch(/^Đó là chìa khoá/)
  })
})

it('"Thôi." to a question is a no, and is said back; with nothing asked they want nothing', async () => {
  const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  expect(await say('Thôi.')).toMatch(/\?$/)
  expect(devices.sends).toEqual([])
})

it.each(['at nine tonight', 'tomorrow morning', 'in ten minutes'])('"%s" right after an order that went moves nothing that they had put off before it', async (words) => {
  const [d] = await there('Beta'); mind = () => '<say>[curious] What is that for?</say>'
  talk.line({ touch: 'next', decision: d!.id }); await pass(50); await say('later')
  const { until } = decisions.get(d!.id)!
  await say('tell Docs to print the menus')
  expect(devices.sends).toHaveLength(1)
  expect(await say(words)).toBe('[curious] What is that for?'.replace('[curious] ', ''))
  expect(decisions.get(d!.id)).toMatchObject({ how: 'later', until })
})

it.each([['ask me about the page order on Friday', 'later'], ['come back to me in ten minutes', 'later'], ['ask me about the beta launch on Friday', undefined], ['remind me of the beta launch tomorrow', undefined], ['hoãn ra mắt beta tới thứ sáu', undefined]] as const)('with nothing before them and the page order waiting, "%s" leaves that %s', async (words, how) => {
  const [d] = await there('Page order'); mind = () => '<say>[calm] I see.</say>'
  talk.line({ touch: 'talk' }); await say(words)
  expect(decisions.get(d!.id)!.how).toBe(how)
})

it.each(['Chief, stop.', 'Chief stop', 'Stop, Chief.', 'okay chief, stop', 'Be quiet.', 'Stop talking.', 'Shut up.', 'Chief, enough.', 'Chief, im đi.'])('"%s" is to Chief: "Noted.", the talk is over, it is quiet for ten minutes at every computer, nobody is sent anything, and what was asked waits', async (words) => {
  const [d] = await there('Beta')
  for (const isAsked of [false, true]) {
    talk.line({ touch: isAsked ? 'next' : 'talk', ...(isAsked && { decision: d!.id }) } as never); await pass(50)
    const from = asked.length
    expect(await say(words), `${isAsked}`).toMatch(/^(?:Noted|Ghi nhận rồi)/)
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    const until = Date.parse(devices.clips.at(-1)!.quiet!) - Date.now()
    expect(until > 9 * 60_000 && until <= 10 * 60_000, `${until}`).toBe(true)
    expect([asked.length - from, devices.sends.length, decisions.get(d!.id)!.how]).toEqual([0, 0, undefined])
    talk.line({ over: 'end' })
  }
})
// A payment was read out while a client sat there (2026-12-30).
describe.each([['Please stay quiet for the next hour. I have a client here.', 'Quiet for an hour.', 60], ['I have a client here.', 'Quiet for an hour.', 60], ['Can you not talk for twenty minutes?', 'Quiet for 20 minutes.', 20], ['Giữ im lặng một tiếng nhé, đang có khách.', 'Im lặng trong một tiếng.', 60]] as const)('"%s"', (words, said, minutes) => {
  it.each(['nothing', 'a question', 'its opening', 'news as they come back'])('with %s before them: that it is quiet is all they hear, and Chief begins none for as long', async (before) => {
    const [d] = await there('Beta')
    if (before === 'nothing') talk.line({ touch: 'talk' })
    if (before === 'a question') { talk.line({ touch: 'next', decision: d!.id }); await pass(50) }
    if (before === 'its opening') { waits('Phone prices', { due: new Date(Date.now() + 10 * 60_000).toISOString() }); talk.changed(); await pass(25_000); expect(last()).toMatch(/phone prices/i) }
    if (before === 'news as they come back') {
      const at = new Date().toISOString()
      reader.write(agents[3]!, 'person', 'Look at the payments.', { state: 'working' }); await pass(1_000)
      reader.write(agents[3]!, 'agent', 'The payment firm charged you twice in December.', { state: 'idle' }); await pass(20 * 60_000)
      reader.goes({ there: true, since: at, lastWord: new Date().toISOString(), wentAt: at }); await pass(5_000)
      expect(last()).toMatch(/^(?:Welcome back|There you are)/)
    }
    mind = () => '<say>[calm] The payment firm charged you twice in December. Shall I have Mail check the whole year?</say>'
    const from = asked.length, clips = devices.clips.length
    expect(await say(words)).toBe(said)
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect(Math.round((Date.parse(devices.clips.at(-1)!.quiet!) - Date.now()) / 60_000)).toBe(minutes)
    expect([asked.length - from, devices.sends.length]).toEqual([0, 0])
    // The devices set the Pro quiet until then, at every computer (cable/chiefPro.ts).
    talk.line({ pro: true, quiet: true }); talk.line({ over: 'end' })
    waits('Button edges'); talk.changed(); await pass((minutes - 1) * 60_000)
    expect(devices.clips).toHaveLength(clips + 1)
    expect(decisions.get(d!.id)!.how).toBeUndefined()
  })
})
it('an answer, or an order, before a wish for quiet still goes, and nothing comes after it', async () => {
  const [d] = await there('Beta', 'Page order')
  talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  expect(await say('Yes. And be quiet for an hour, I have a client here.')).toMatch(new RegExp(`(?:Sent to|Told|It is with|it is with) .*Quiet for an hour\\.$`))
  expect(devices.sends).toMatchObject([{ agentId: d!.agent }])
  expect(devices.clips.at(-1)).toMatchObject({ ends: true, quiet: expect.any(String) })
})
// "Quiet for an hour." was all they heard, whatever they had asked in the same breath (2026-12-31).
describe('what they ask beside a wish for quiet is answered', () => {
  const EIGHT = '<say>[calm] Eight came in. Shall I ask for the names?</say>'
  it.each(['How many boats came in? Whisper.', 'whisper, how many boats came in?', 'How many boats came in? quiet', 'Mấy chuyến vào rồi? Im lặng.'])('"%s": one bare word is no wish, and the talk goes on', async (words) => {
    mind = () => (words.startsWith('M') ? '<say>[calm] Có tám chuyến rồi.</say>' : EIGHT)
    talk.line({ touch: 'talk' })
    expect(await say(words)).toMatch(/^(?:Eight came in\.|Có tám chuyến rồi\.)/)
    expect(devices.clips.at(-1)).not.toHaveProperty('ends')
    expect(devices.clips.at(-1)).not.toHaveProperty('quiet')
    expect(asked.at(-1)).toContain(words)
  })
  it.each(['How many boats came in? Be quiet for an hour.', 'Please stay quiet for the next hour, I have a client here. How many boats came in?'])('"%s": it is answered, and then it is quiet', async (words) => {
    mind = () => EIGHT
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe('Eight came in. Quiet for an hour.')
    expect(devices.clips.at(-1)).toMatchObject({ ends: true, quiet: expect.any(String) })
    expect(asked.at(-1)).not.toMatch(/They said: "[^"]*quiet/)
    talk.line({ pro: true, quiet: true }); talk.line({ over: 'end' })
    const clips = devices.clips.length
    waits('Button edges'); talk.changed(); await pass(50 * 60_000)
    expect(devices.clips).toHaveLength(clips)
  })
  // "I'll keep that private while I'm quiet." was all they got (2026-12-31).
  it.each(['What did the payment firm say? I have a client here.', 'Tell me what the payment firm said, and be quiet for an hour.'])('"%s": money or not', async (words) => {
    mind = () => '<say>[calm] The payment firm charged you 480 dollars twice in December.</say>'
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe('The payment firm charged you 480 dollars twice in December. Quiet for an hour.')
    expect(devices.clips.at(-1)).toMatchObject({ ends: true, quiet: expect.any(String) })
  })
  it('where the model has no answer it is quiet all the same', async () => {
    mind = () => Promise.reject(new SessionFailed('timeout', true))
    talk.line({ touch: 'talk' })
    void say('How many boats came in? Be quiet for an hour.'); await pass(60_000)
    expect(last()).toMatch(/Quiet for an hour\.$/)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true, quiet: expect.any(String) })
  })
  it('where it takes long they hear that, and then both', async () => {
    mind = async () => { await new Promise((done) => { setTimeout(done, 6_000) }); return EIGHT }
    talk.line({ touch: 'talk' })
    void say('How many boats came in? Be quiet for an hour.'); await pass(20_000)
    expect(last()).toMatch(/Eight came in\. Quiet for an hour\.$/)
  })
})
describe('an order or an answer beside a wish for quiet: nothing but what became of it and the quiet is said', () => {
  const ELSE = '<say>[calm] The payment firm charged you twice in December. Shall I have Mail check the whole year?</say>'
  const ends = (said: string): void => {
    expect(said).toMatch(/Quiet for an hour\.$/)
    expect(said).not.toMatch(/\?|payment/)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true, quiet: expect.any(String) })
  }
  it.each(['Tell Docs to delete the old list, and be quiet for an hour.', 'Yes, but not on the first page. I have a client here.', 'The other one, and be quiet for an hour.', 'No, on Monday. Be quiet for an hour.'])('"%s", with a question before them and with none', async (words) => {
    const [d] = await there('Beta')
    mind = () => ELSE
    talk.line({ touch: 'talk' }); ends(await say(words)); talk.line({ over: 'end' })
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    ends(await say(words))
    expect(devices.sends.filter(({ text }) => /delete|quiet|client/i.test(text))).toEqual([])
  })
  it('they go on while their word is on its way: the quiet is not lost with it', async () => {
    const [d] = await there('Beta')
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 8_000) }); return { ok: true } }
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    void say('Yes. I have a client here.'); await pass(1_500)
    mind = () => ELSE
    await say('What did Mail find in that letter?'); await pass(20_000)
    expect(devices.felt.join(' ')).not.toContain('payment')
    expect(devices.clips.some((clip) => clip.quiet !== undefined && clip.ends)).toBe(true)
  })
  it.each(['fails', 'never answers'])('the model %s: it is quiet all the same, and that nothing went is said', async (how) => {
    const d = waits('Rose page border', { question: 'How wide?', options: ['One pixel', 'Two pixels'], spoken: 'How wide shall the border be?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    mind = () => (how === 'fails' ? Promise.reject(new SessionFailed('timeout', true)) : new Promise<string>(() => {}))
    void say('Three pixels, and be quiet for an hour.'); await pass(60_000)
    ends(last())
    expect(last()).toContain("That isn't done yet.")
    expect(devices.sends).toEqual([])
  })
  it('while that is still being said, and before the Pro is set so, it holds already', async () => {
    talk.line({ touch: 'talk' }); ends(await say('Please be quiet for an hour.'))
    mind = () => ELSE
    // What it would offer behind its answer is left out, as while it is quiet.
    expect(await say('What did Mail find in that letter?')).toBe('The payment firm charged you twice in December.')
  })
  describe.each(['Never mind. I have a client here.', 'Cancel that, and be quiet for an hour.'])('"%s", with an order of theirs still on its way', (words) => {
    const held = async (more: object = {}): Promise<void> => {
      devices.taking = async () => ({ ok: true, held: true, id: 'h1', ...more })
      talk.line({ touch: 'talk' }); await say('Tell Docs to add the logo.')
      expect(devices.sends).toHaveLength(1)
    }
    it('takes it back where a question of its agent holds it', async () => {
      reader.write(agents[1]!, 'agent', 'May I read the folder?', { state: 'asking' }); await held({ asks: true })
      const said = await say(words)
      ends(said)
      expect(devices.dropped).toEqual(['h1'])
      expect(said).not.toContain('done yet')
      expect(last()).toContain('canceled')
    })
    it('and what they ordered behind that is told as not done', async () => {
      reader.write(agents[1]!, 'agent', 'May I read the folder?', { state: 'asking' }); await held({ asks: true })
      const said = await say('Never mind. Delete the list. I have a client here.')
      ends(said)
      expect(said).toContain("The rest isn't done yet.")
    })
    it('or says that it is not done, where nobody can tell whether it is said to Chief', async () => {
      await held()
      expect(await say(words)).toBe("That isn't done yet. Quiet for an hour.")
      expect(devices.sends).toHaveLength(1)
    })
    it('or its agent has it, and is told to stop', async () => {
      await talk.close(); whom = async () => 4; await start(); await held()
      expect(await say(words)).toBe('Quiet for an hour.')
      expect(devices.sends.slice(1)).toMatchObject([{ agentId: agents[1]!.id, text: 'Please stop that: I changed my mind.' }])
    })
  })
  it.each(['Okay. I have a client here.', 'Ok, be quiet for an hour.', "Yes. I'm with the boss."])('"%s" is a yes, and goes', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say(words)).toMatch(/Sent to|Told|It is with|it is with/)
    expect(devices.sends).toMatchObject([{ agentId: d!.agent }])
  })
  it.each(['Give me the second one. I have a client here.', "Don't tell Docs. The boss is here.", 'Đừng gửi nữa. Có khách rồi.', 'Thôi khỏi. Có khách rồi.'])('"%s": they are told where that is not done', async (words) => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
    talk.line({ touch: 'talk' }); await say(words.startsWith('Give') ? 'How is Docs?' : 'Tell Docs to add the logo.')
    if (words.startsWith('Give')) { const d = waits('Border', { question: 'Which one?', options: ['The thin one', 'The wide one'], spoken: 'Which border?' }); talk.line({ touch: 'next', decision: d.id }); await pass(50) }
    const from = devices.sends.length, said = await say(words)
    expect(said).toMatch(/(?:Quiet for an hour|Im lặng trong một tiếng)\.$/)
    if (devices.sends.length === from && !devices.dropped.length) expect(said).toMatch(/isn't done yet|chưa làm/)
  })
  it.each(['I have a client here.', "I'm with the client."])('"%s" chooses no way that is called so', async (words) => {
    const d = waits('First', { question: 'Which page goes first, for the client or the team?', options: ['The client page', 'The team page'], spoken: 'Which page goes first, for the client or the team?', yes: undefined, no: undefined })
    talk.line({ touch: 'talk' }); await pass(50); talk.line({ touch: 'next', decision: d.id }); await pass(50)
    ends(await say(words))
    expect(devices.sends).toEqual([])
  })
  it.each([
    ['Anna', 'Raise it to 4,500?', 'The salary of Anna is due. Raise it to 4,500?'], ['Miller', 'Send them 900 today?', 'The invoice of Miller is open. Send them 900 today?'],
    ['Letter', 'Send them the 4,500?', 'The letter is ready. Send them the 4,500?'], ['Phone prices', 'Put them at forty nine from today?', 'Put them at forty nine from today?'],
  ])('while it is quiet, a question that they tap is read out, and is what they answer: "%s"', async (topic, question, spoken) => {
    const d = waits(topic, { question, options: ['Yes, do that', 'No'], spoken, topic })
    talk.line({ pro: true, quiet: true }); await pass(50)
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(last()).toContain(question)
    await say('No.')
    expect(devices.sends).toMatchObject([{ agentId: d.agent, text: expect.stringMatching(/^No/) }])
  })
  it.each(["Never mind, that's fine. I have a client here.", 'Never mind, thanks. I have a client here.', 'Đừng gửi nữa, cảm ơn. Có khách rồi.'])('"%s" leaves nothing undone', async (words) => {
    reader.write(agents[1]!, 'agent', 'May I read the folder?', { state: 'asking' })
    devices.taking = async () => ({ ok: true, held: true, id: 'h1', asks: true })
    talk.line({ touch: 'talk' }); await say('Tell Docs to add the logo.')
    const said = await say(words)
    expect(devices.dropped).toEqual(['h1'])
    expect(said).not.toMatch(/done yet|chưa làm/)
    expect(said).toMatch(/(?:Quiet for an hour|Im lặng trong một tiếng)\.$/)
  })
  it.each([['by a hold', 5], ['by its time', 5], ['by a hold', 30]] as const)('an answer that its agent refuses once it is quiet is told as the quiet ends %s, and goes at their yes alone (the talk over after %d s)', async (how, after) => {
    const [d] = await there('Beta')
    let isRefused = true
    devices.taking = async () => { if (!isRefused) return { ok: true }; await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    void say('Yes. I have a client here.'); await pass(after * 1_000); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); await pass(60_000)
    const clips = devices.clips.length, sends = devices.sends.length
    expect(decisions.get(d!.id)?.how).toBeUndefined()
    await pass(how === 'by its time' ? 60 * 60_000 : 60_000)
    expect(devices.clips).toHaveLength(clips)
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    const text = lostSaid([reader.agent(d!.agent)!.name], true, 'en')
    expect(devices.clips[clips]?.text).toBe(text.replace(/^\[\w+\] /, ''))
    expect(devices.sends).toHaveLength(sends)
    isRefused = false
    await say('Yes.')
    expect(devices.sends).toHaveLength(sends + 1)
  })
  it.each([
    ['Tell Docs to stop the tests.', 'taken'], ['Tell Docs to stop the tests, please.', 'taken'],
    ['Tell Docs to add the logo. Tell Site to stop the tests.', 'other'], ['Tell Docs to write down why we stop the tests.', 'other'], ["Tell Site the letter is ready. Don't tell Docs.", 'other'], ["The logo is new. Don't tell Docs.", 'asked'], ["Never mind. Don't tell Docs.", 'refused'], ["Never mind, don't tell Docs.", 'refused'], ["Don't send that.", 'refused'], ["Don't tell Site.", 'asked'], ['How is Docs?', 'asked'],
    ["Don't bother me now.", 'asked'], ['Đừng nói gì nữa.', 'asked'], ["Don't ask me again about the menu.", 'asked'], ['Cancel my reminder.', 'asked'], ['Never mind the noise, what is Docs doing?', 'asked'],
    ["Tell Docs: don't send the letter.", 'other'], ['Tell Docs to stop the tests of the menu.', 'other'],
  ] as const)('an order that its agent refused in the quiet, then "%s": it is asked about as the quiet ends only where that is not settled (%s)', async (words, how) => {
    let isRefused = true
    devices.taking = async () => { if (!isRefused) return { ok: true }; await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'talk' }); await pass(50)
    void say('Tell Docs to stop the tests. I have a client here.'); await pass(5_000); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); await pass(60_000)
    isRefused = how !== 'taken' && how !== 'other'
    talk.line({ touch: 'talk' }); await pass(50); void say(words); await pass(60_000); talk.line({ over: 'end' }); await pass(90_000)
    const clips = devices.clips.length
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    const asks = devices.clips.slice(clips).filter(({ text }) => (['en', 'vi'] as const).some((tongue) => [lostSaid(['Docs'], false, tongue), stillSaid('Docs', 'Stop the tests.', tongue)].some((one) => one.endsWith(text))))
    expect(asks).toHaveLength(how === 'asked' || how === 'other' ? 1 : 0)
    // Docs took another thing meanwhile: is it still wanted?
    if (words.startsWith('Tell Docs') && how === 'other') expect(asks[0]?.text).toBe("'Stop the tests' never reached Docs. Still send it?")
  })
  it.each(['Tell Docs not to send the letter.', 'Tell Docs to use version 2.5.'])('"%s", refused in the quiet and taken as they say it once more, is not asked about, also where it was taken before the refusal came', async (words) => {
    let n = 0
    devices.taking = async () => { if (n++) return { ok: true }; await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'talk' }); await pass(50)
    void say(`${words} I have a client here.`); await pass(5_000); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); await pass(1_000)
    talk.line({ touch: 'talk' }); await pass(50); void say(words); await pass(100_000); talk.line({ over: 'end' }); await pass(90_000)
    expect(devices.sends).toHaveLength(2)
    const clips = devices.clips.length
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    expect(devices.clips.slice(clips).filter(({ text }) => /did not arrive|never arrived|never reached/.test(text))).toEqual([])
  })
  it.each([['Tell Docs to stop the tests.', 0], ['Please tell Docs to stop the tests, please.', 0], ['Tell Docs to stop the tests of the menu.', 1], ['Tell Docs to add the logo. Tell Site to stop the tests.', 1]] as const)('an order refused here in the quiet, and "%s" taken at another computer since: asked about %d times', async (words, times) => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'talk' }); await pass(50)
    void say('Tell Docs to stop the tests. I have a client here.'); await pass(5_000); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); await pass(60_000)
    const other = new Book(folder('bbbbbbdd')), here = new Book(dir)
    other.write('talk', { t: new Date().toISOString(), heard: words, said: 'Sent!', sent: agents.filter(({ name }) => words.includes(name!)).map(({ id, name }) => ({ agent: id, ok: true, went: new RegExp(`${name} to ([^.]+\\.)`).exec(words)![1]! })) })
    other.readOn(); here.readOn(); const had = here.have(); here.take(other.after(had, 1e6).lines, had); talk.shared()
    await pass(90_000)
    const clips = devices.clips.length
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    expect(devices.clips.slice(clips).filter(({ text }) => text.includes("'Stop the tests' never reached Docs. Still send it?"))).toHaveLength(times)
    expect(devices.clips.slice(clips).filter(({ text }) => text.includes('did not arrive'))).toEqual([])
  })
  it.each((['the talk over', 'the talk still open'] as const).flatMap((end) => [[end, false], [end, true]] as const))('the light held while an order is on its way, %s (taken: %s): nothing is said into the quiet, and what is refused twice is asked about as it opens', async (end, ok) => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return ok ? { ok } : { ok, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'talk' }); await pass(50)
    void say('Tell Docs to stop the tests.'); await pass(15_000)
    if (end === 'the talk over') talk.line({ over: 'end' })
    talk.line({ pro: true, quiet: true })
    const held = devices.clips.length
    await pass(90_000); if (end !== 'the talk over') talk.line({ over: 'end' }); await pass(60_000)
    expect(devices.clips.slice(held)).toEqual([])
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    expect(devices.clips.slice(held).map(({ text }) => text).filter((text) => lostSaid(['Docs'], false, 'en').endsWith(text))).toHaveLength(ok ? 0 : 1)
    expect(devices.sends).toHaveLength(ok ? 1 : 2)
  })
  it.each([['the light held and opened again', true, false], ['the light held and opened again', true, true], ['the talk over, and never quiet', false, false], ['the talk over, and never quiet', false, true]] as const)('%s before the agent answers (quiet: %s, taken: %s): what is refused goes once more by itself, and is asked about once', async (_, isHeld, ok) => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return ok ? { ok } : { ok, again: true, why: 'its input is taken' } }
    talk.line({ touch: 'talk' }); await pass(50)
    void say('Tell Docs to stop the tests.'); await pass(5_000); talk.line({ over: 'end' })
    if (isHeld) { talk.line({ pro: true, quiet: true }); await pass(5_000); talk.line({ pro: true, quiet: false }) }
    await pass(5 * 60_000)
    expect(devices.clips.map(({ text }) => text).filter((text) => lostSaid(['Docs'], false, 'en').endsWith(text))).toHaveLength(ok ? 0 : 1)
    expect(devices.sends).toHaveLength(ok ? 1 : 2)
  })
  it.each(['given twice, and refused twice', 'told of already', 'refused while they talk again'] as const)('an order refused after its talk is over, %s', async (how) => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    const asks = (): number => devices.clips.filter(({ text }) => lostSaid(['Docs'], false, 'en').endsWith(text)).length
    const order = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(50); void say('Tell Docs to stop the tests.'); await pass(5_000); talk.line({ over: 'end' }); await pass(1_000) }
    await order()
    if (how === 'given twice, and refused twice') {
      await order(); await pass(3 * 60_000)
      expect(asks()).toBe(1)
      devices.taking = async () => ({ ok: true }); const sent = devices.sends.length
      talk.line({ touch: 'talk' }); await pass(50); await say('Yes.')
      expect(devices.sends).toHaveLength(sent + 1)
    } else if (how === 'told of already') {
      await pass(36_000)
      talk.line({ touch: 'talk' }); await pass(50)
      const said = await say('Did Docs get my message?')
      expect(said).toContain('did not'); talk.line({ over: 'end' })
      const before = asks(); await pass(10 * 60_000)
      expect(asks()).toBe(before)
    } else {
      talk.line({ touch: 'talk' }); await pass(50); void say('How is Shop?'); await pass(60_000); talk.line({ over: 'end' }); await pass(5 * 60_000)
      expect(asks()).toBe(1)
    }
  })
  describe('orders that Docs refused after the talk', () => {
    const refused = async (...orders: string[]): Promise<void> => {
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
      for (const words of orders) { talk.line({ touch: 'talk' }); await pass(50); void say(words); await pass(5_000); talk.line({ over: 'end' }); await pass(1_000) }
    }
    const asks = (): string[] => devices.clips.map(({ text }) => text).filter((text) => /did not arrive|didn't reach|never (?:reached|arrived)|chưa tới/.test(text))
    const docs = (): ChiefAgent => agents.find(({ name }) => name === 'Docs')!
    const elsewhere = (heard: string): void => {
      const other = new Book(folder('bbbbbbde')), here = new Book(dir)
      other.write('talk', { t: new Date().toISOString(), heard, said: 'Sent to Docs!', sent: [{ agent: docs().id, ok: true }] })
      other.readOn(); here.readOn(); const had = here.have(); here.take(other.after(had, 1e6).lines, had); talk.shared()
    }
    it.each([
      ['typed by hand', "'Stop the tests' never reached Docs. Still send it?", () => { reader.write(docs(), 'person', 'Stop the tests.', { state: 'working' }) }],
      ['another thing typed by hand', "'Stop the tests' never reached Docs. Still send it?", () => { reader.write(docs(), 'person', 'Look at the logo first.', { state: 'working' }) }],
      ['said another way at another computer', "'Stop the tests' never reached Docs. Still send it?", () => { elsewhere('Tell Docs I want no more tests now.') }],
      ['said in Vietnamese at another computer', "Lời 'Stop the tests' chưa tới Docs. Vẫn gửi chứ?", () => { elsewhere('Bảo Docs dừng kiểm thử.') }],
    ] as const)('Docs took something of theirs since, %s: the question names the words, and a yes sends them once', async (_, question, since) => {
      await refused('Tell Docs to stop the tests.'); since(); await pass(3 * 60_000)
      expect(asks()).toEqual([expect.stringContaining(question)])
      devices.taking = async () => ({ ok: true }); const sent = devices.sends.length
      talk.line({ touch: 'talk' }); await pass(50); await say('Yes.')
      expect(devices.sends.slice(sent).map(({ text }) => text.split('\n')[0])).toEqual(['Stop the tests.'])
    })
    it('what went to another agent since changes nothing', async () => {
      await refused('Tell Docs to stop the tests.'); reader.write(agents.find(({ name }) => name === 'Site')!, 'person', 'Stop the tests.', { state: 'working' }); await pass(3 * 60_000)
      expect(asks()).toEqual([expect.stringContaining('Your word to Docs did not arrive. Send it again?')])
    })
    it('two of them, and Docs took something since: one is asked about at a time, and a yes sends that one alone', async () => {
      await refused('Tell Docs to stop the tests.', 'Tell Docs to add the logo.'); reader.write(docs(), 'person', 'Look at the menu first.', { state: 'working' }); await pass(3 * 60_000)
      expect(asks()).toEqual([expect.stringContaining("'Stop the tests' never reached Docs. Still send it?")])
      devices.taking = async () => ({ ok: true }); const sent = devices.sends.length
      talk.line({ touch: 'talk' }); await pass(50); await say('Yes.'); talk.line({ over: 'end' })
      expect(devices.sends.slice(sent).map(({ text }) => text.split('\n')[0])).toEqual(['Stop the tests.'])
      await pass(60 * 60_000)
      expect(asks().at(-1)).toContain("'Add the logo' never reached Docs. Still send it?")
    })
    it.each([["Tell Docs that Miller's salary is 4000 euros.", "'Miller's salary is 4000 euros' never reached Docs. Still send it?"], ['Tell Docs that Anna is leaving. I have a client here.', "'Anna is leaving' never reached Docs. Still send it?"]])('"%s", with others about: the question names the words', async (words, question) => {
      await refused(words)
      reader.write(docs(), 'person', 'Look at the menu first.', { state: 'working' })
      new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true }); talk.shared(); await pass(2 * 60_000)
      talk.line({ pro: true, quiet: true }); talk.line({ pro: true, quiet: false }); talk.changed(); await pass(60_000)
      expect(asks()).toEqual([expect.stringContaining(question)])
    })
    it("two of them, and \"don't tell Docs\" to the one that was named: the other is still asked about", async () => {
      await refused('Tell Docs to stop the tests.', 'Tell Docs to add the logo.'); reader.write(docs(), 'person', 'Look at the menu first.', { state: 'working' }); await pass(3 * 60_000)
      expect(asks()).toHaveLength(1)
      talk.line({ touch: 'talk' }); await pass(50); await say("Never mind, don't tell Docs."); talk.line({ over: 'end' }); await pass(2 * 60 * 60_000)
      expect(asks().at(-1)).toContain("'Add the logo' never reached Docs. Still send it?")
    })
    it('held for Docs, typed by hand meanwhile, and then lost: the question names the words', async () => {
      devices.taking = async () => ({ ok: true, held: true, id: 'h7', asks: true })
      talk.line({ touch: 'talk' }); await pass(50); await say('Tell Docs to stop the tests.'); talk.line({ over: 'end' }); await pass(60_000)
      reader.write(docs(), 'person', 'Stop the tests.', { state: 'working' }); await pass(60_000)
      talk.line({ sent: { id: 'h7', agentId: docs().id, ok: false } }); await pass(3 * 60_000)
      expect(asks()).toEqual([expect.stringContaining("'Stop the tests' never reached Docs. Still send it?")])
    })
    it('two of them: they hear that it is two before their yes sends both', async () => {
      await refused('Tell Docs to stop the tests.', 'Tell Docs to add the logo.'); await pass(3 * 60_000)
      expect(asks()).toEqual([expect.stringContaining("Two of your messages didn't reach Docs. Should I resend both?")])
      devices.taking = async () => ({ ok: true }); const sent = devices.sends.length
      talk.line({ touch: 'talk' }); await pass(50); await say('Yes.')
      expect(devices.sends.slice(sent).map(({ text }) => text.split('\n')[0]).sort()).toEqual(['Add the logo.', 'Stop the tests.'])
    })
    it('how many, in words', () => {
      expect(lostSaid(['Docs', 'Docs', 'Docs'], false, 'en')).toBe("[sorry] Three of your messages didn't reach Docs. Should I resend all three?")
      expect(lostSaid(['Docs', 'Docs'], false, 'vi')).toBe('[sorry] Có hai lời nhắn không đến được Docs. Gửi lại cả hai nhé?')
      expect(lostSaid(['Docs', 'Docs', 'Docs'], false, 'vi')).toBe('[sorry] Có ba lời nhắn không đến được Docs. Gửi lại cả ba nhé?')
    })
    it.each([2_000, 9_000])('a second yes %d ms after the first, with the first on its way: it goes once, and is not asked about again', async (ms) => {
      await refused('Tell Docs to stop the tests.'); await pass(3 * 60_000)
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 20_000) }); return { ok: true } }
      const sent = devices.sends.length, before = asks().length
      talk.line({ touch: 'talk' }); await pass(50); void say('Yes.'); await pass(ms); void say('Yes.'); await pass(60_000)
      expect(devices.sends).toHaveLength(sent + 1)
      talk.line({ over: 'end' }); await pass(10 * 60_000)
      expect(asks()).toHaveLength(before)
    })
    it('a yes that its agent refuses once more is asked about once more, and the next yes sends it', async () => {
      await refused('Tell Docs to stop the tests.'); await pass(3 * 60_000)
      devices.taking = async () => ({ ok: false, again: true, why: 'its input is taken' }); talk.line({ touch: 'talk' }); await pass(50)
      const sent = devices.sends.length
      expect(await say('Yes.')).toContain('again?')
      devices.taking = async () => ({ ok: true }); await say('Yes.')
      expect(devices.sends).toHaveLength(sent + 2)
    })
    it('told that one did not reach it, they are asked about the other one alone', async () => {
      await refused('Tell Docs to stop the tests.', 'Tell Docs to add the logo.'); await pass(36_000)
      talk.line({ touch: 'talk' }); await pass(50); expect(await say('Did Docs get my message?')).toContain('did not reach Docs'); talk.line({ over: 'end' }); await pass(10 * 60_000)
      expect(asks().at(-1)).toContain('Your word to Docs did not arrive. Send it again?')
      devices.taking = async () => ({ ok: true }); const sent = devices.sends.length
      talk.line({ touch: 'talk' }); await pass(50); await say('Yes.')
      expect(devices.sends.slice(sent).map(({ text }) => text.split('\n')[0])).toEqual(['Stop the tests.'])
    })
  })
  it('an order on a Pro that was quiet before is answered aloud, as they speak with it', async () => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: true } }
    talk.line({ pro: true, quiet: true }); talk.line({ touch: 'talk' }); await pass(50)
    void say('Tell Docs to stop the tests.'); await pass(60_000)
    expect(last()).toContain('Told Docs: ')
  })
  it('a yes to what is before them, beside an order they take back and a wish for quiet, is not hidden', async () => {
    reader.write(agents[1]!, 'agent', 'May I read the folder?', { state: 'asking' })
    devices.taking = async () => ({ ok: true, held: true, id: 'h1', asks: true })
    const d = waits('Gamma'); talk.line({ touch: 'talk' }); await say('Tell Docs to add the logo.')
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    const sent = devices.sends.length, said = await say("Don't tell Docs. Okay, do it. I have a client here.")
    expect(devices.dropped).toEqual(['h1'])
    if (devices.sends.length === sent) expect(said).toContain("The rest isn't done yet.")
  })
  it('the quiet is said once, also where they open it again before their word is there', async () => {
    const [d] = await there('Beta')
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: true } }
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    const from = devices.felt.length
    void say('Yes. I have a client here.'); await pass(20_000)
    talk.line({ pro: true, quiet: true }); await pass(50); talk.line({ pro: true, quiet: false }); await pass(40_000)
    expect(devices.felt.slice(from).join(' ').match(/Quiet for an hour/g)).toHaveLength(1)
  })
  it('"Send it." while their yes is on its way is not called undone', async () => {
    const [d] = await there('Beta')
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 5_000) }); return { ok: true } }
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    void say('Yes. I have a client here.'); await pass(1_000)
    void say('Send it.'); await pass(20_000)
    expect(devices.felt.join(' ')).not.toContain('done yet')
    expect(devices.sends).toHaveLength(1)
  })
  it('one that they put off is not called unsent', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say('Remind me at two. I have a client here.')).toBe('Quiet for an hour.')
    expect(decisions.get(d!.id)!.how).toBe('later')
  })
  it('two orders go, or that one did not is said', async () => {
    talk.line({ touch: 'talk' })
    const said = await say('Tell Docs to add the logo, and tell Shop to paint the door, and be quiet for an hour.')
    ends(said)
    if (devices.sends.length < 2) expect(said).toContain(devices.sends.length ? "The rest isn't done yet." : "That isn't done yet.")
    else expect(said).not.toContain('done yet')
  })
  it('an answer the model reads goes, with none of its own words said', async () => {
    const d = waits('Rose page border', { question: 'How wide?', options: ['One pixel', 'Two pixels'], spoken: 'How wide shall the border be?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    mind = async () => { await delivery.decide(talk.turn()!, { decision: d.id, words: 'three pixels' }); return ELSE }
    ends(await say('Three pixels, and be quiet for an hour.'))
    expect(devices.sends).toMatchObject([{ agentId: d.agent, text: expect.stringMatching(/three pixels/i) }])
  })
  it('an agent that did not get it is told of, and nothing asked; a slow one too', async () => {
    const [d, e] = await there('Beta', 'Page order')
    devices.taking = async () => ({ ok: false, reason: 'gone' })
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    ends(await say('Yes. I have a client here.'))
    talk.line({ over: 'end' }); devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: true } }
    talk.line({ touch: 'next', decision: e!.id }); await pass(50)
    void say('Yes. I have a client here.'); await pass(60_000)
    expect(devices.clips.at(-1)!.text + devices.clips.at(-2)!.text).toContain('Quiet for an hour.')
    expect(devices.clips.some((clip) => clip.quiet !== undefined && clip.ends)).toBe(true)
  })
  it('in words that only the model knows for one: it says so by its tool, and nothing it writes after that is said', async () => {
    talk.line({ touch: 'talk' })
    mind = async () => { talk.turn()!.hush = Date.now() + 3_600_000; return ELSE }
    ends(await say('My mother in law came over and sits right by the desk.'))
  })
})
describe('what they asked for aloud they take back aloud', () => {
  const HOUR = 3_600_000
  /** They want quiet for an hour, and something begins to wait meanwhile. The devices set it so once that was said. */
  const quiet = async (): Promise<Decision> => {
    talk.line({ touch: 'talk' })
    expect(await say('Please stay quiet for the next hour.')).toBe('Quiet for an hour.')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true })
    const d = waits('Page order')
    talk.changed(); await pass(5 * 60_000)
    asked = []
    return d
  }
  /** As the devices do once that was said: it is over at every computer. */
  const ends = (): void => { talk.line({ pro: true, quiet: false }) }
  const say_ = (text: string) => async (): Promise<string> => `<say>[calm] ${text}</say>`
  it.each([['You can talk again.', 'Speaking up again.'], ['Okay, my call is over.', 'Good, back with you.'], ['Nói lại được rồi.', 'Nói lại đây.']])('“%s” ends the quiet with its answer, and what waited is brought up', async (words, answer) => {
    const d = await quiet()
    isOver = async () => true; mind = say_(answer)
    talk.line({ touch: 'talk' })
    expect(await say(words)).toContain(answer)
    expect(quietly).toEqual([{ wish: 'Please stay quiet for the next hour.', heard: words }])
    expect(asked[0]).toContain('You were quiet, as they asked, and with this that is over.')
    expect(asked[0]).not.toContain('You are quiet')
    expect(Date.parse(devices.clips.at(-1)!.quiet!)).toBeLessThanOrEqual(Date.now())
    ends(); talk.line({ over: 'silence' })
    await pass(2 * 60_000)
    expect(devices.clips.some(({ about }) => about === d.id)).toBe(true)
  })
  // "Back on, and listening." was struck three times as done by nobody, and they heard "I cannot do that yet." (2027-01-01).
  it('and that it is back is so, whatever the judge makes of it', async () => {
    await quiet(); claimed = (one) => one.startsWith('Back on')
    isOver = async () => true; mind = say_('Back on, and listening.')
    talk.line({ touch: 'talk' }); expect(await say('You can talk again.')).toContain('Back on, and listening.'); expect(asked).toHaveLength(1)
  })
  // "She has gone, we can go on." got silence, as the judge took it for somebody else's (2026-12-31).
  it('words that end it are for Chief, whatever the judge makes of them, and it is not asked', async () => {
    let odds = -5, asks = 0
    await talk.close()
    whom = async () => { asks++; return odds }
    await start(); talk.line({ touch: 'talk' }); await pass(50)
    // Others are about, so the judge has a word in each.
    for (const one of ['they moved the desk over there', 'she is back on Thursday']) await say(one)
    odds = 6
    await quiet()
    mind = say_('Mail has two letters left.')
    talk.line({ touch: 'talk' }); await say('What is Mail doing?')
    isOver = async () => true; mind = say_('Good, back with you.')
    ;[odds, asks] = [-5, 0]
    expect(await say('She has gone, we can go on.')).toContain('Good, back with you.')
    expect(asks).toBe(0)
  })
  it('what they ask with it is answered whole', async () => {
    const d = await quiet()
    isOver = async () => true
    talk.line({ touch: 'talk' })
    const said = await say('What is waiting?')
    expect(said).toContain(d.spoken)
    expect(devices.clips.at(-1)!.quiet).toBeDefined()
  })
  it('an order that ends none goes, and it stays quiet', async () => {
    const until = stamp(Date.now() + HOUR), docs = reader.add('Docs')
    await quiet()
    talk.line({ touch: 'talk' })
    await say('Tell Docs it can go on again.')
    expect(quietly).toHaveLength(1)
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/go on again/i) }])
    expect(devices.clips.at(-1)).not.toHaveProperty('quiet')
    mind = say_('Mail has two letters left.')
    await say('And what is Mail doing?')
    expect(asked.at(-1)).toContain(`You are quiet until ${until}, as they asked.`)
  })
  it('with no word in time it stays quiet, and they hear their answer', async () => {
    await quiet()
    isOver = async () => { throw new Error('timeout') }
    mind = say_('Good to hear.')
    talk.line({ touch: 'talk' })
    expect(await say('Okay, my call is over.')).toBe('Good to hear.')
    expect(devices.clips.at(-1)).not.toHaveProperty('quiet')
  })
  it('an answer begun at their pause, as one that is quiet, is not said', async () => {
    await quiet()
    isOver = async () => true
    mind = async (text) => `<say>[calm] ${text.includes('You are quiet') ? 'I stay quiet until one.' : 'Mail has two letters left.'}</say>`
    const words = "I'm free again, what is Mail doing?"
    talk.line({ touch: 'talk' })
    talk.line({ perhaps: { id: `v${voices + 1}`, text: words } }); await pass(600)
    expect(asked.some((text) => text.includes('You are quiet'))).toBe(true)
    const said = await say(words)
    expect(said).toContain('Mail has two letters left.')
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('I stay quiet')
  })
  it('where they went on before a word of it was said it is quiet still, and asked anew', async () => {
    await quiet()
    isOver = async () => true
    mind = async () => await new Promise<string>(() => {})
    talk.line({ touch: 'talk' })
    void say('Okay, my call is over.'); await pass(20)
    isOver = async () => false; mind = say_('Mail has two letters left.')
    await say('And what is Mail doing?')
    expect(devices.clips.at(-1)).not.toHaveProperty('quiet')
    expect(asked.at(-1)).toContain('You are quiet until')
  })
  // The devices end it once the clip was heard, and their word on it comes after that.
  it('from its clip on it is over, though the devices have not said so yet: what they say into that is not to one that is quiet', async () => {
    await quiet()
    isOver = async () => true; mind = say_('Back with you.')
    talk.line({ touch: 'talk' })
    await say('Okay, my call is over.')
    // A word from before it.
    talk.line({ pro: true, quiet: true })
    isOver = async () => false; mind = say_('Mail has two letters left.')
    await say('What is Mail doing?')
    expect(quietly).toHaveLength(1)
    expect(asked.at(-1)).not.toContain('quiet')
    ends()
    // And the next wish, at another computer, counts.
    talk.line({ pro: true, quiet: true })
    await say('What is Mail doing now?')
    expect(quietly).toHaveLength(2)
  })
  it('where the devices went before they heard of it, it is as they say when they are back', async () => {
    await quiet()
    isOver = async () => true; mind = say_('Back with you.')
    talk.line({ touch: 'talk' })
    await say('Okay, my call is over.')
    talk.line({ pro: false, quiet: true }); talk.line({ pro: true, quiet: true })
    isOver = async () => false
    talk.line({ touch: 'talk' })
    await say('What is Mail doing?')
    expect(quietly).toHaveLength(2)
  })
  it('where the Pro took no word of it, it is quiet still', async () => {
    await quiet()
    isOver = async () => true; mind = say_('Back with you.')
    devices.takes = () => false
    talk.line({ touch: 'talk' })
    await say('Okay, my call is over.'); await pass(5_000)
    isOver = async () => false; devices.takes = () => true
    await say('What is Mail doing?')
    expect(quietly).toHaveLength(2)
  })
  it('is known at a computer where they did not ask for it', async () => {
    const until = stamp(Date.now() + HOUR)
    const other = new Book(folder()), here = new Book(dir), base = here.have()
    other.write('talk', { t: new Date().toISOString(), heard: 'Be quiet for an hour.', said: 'Quiet for an hour.', busy: new Date(Date.now() + HOUR).toISOString(), hush: true })
    here.take(other.after(base, 1e6).lines, base); talk.shared(); talk.line({ pro: true, quiet: true })
    mind = say_('Mail has two letters left.')
    talk.line({ touch: 'talk' })
    await say('What is Mail doing?')
    expect(quietly).toEqual([{ wish: 'Be quiet for an hour.', heard: 'What is Mail doing?' }])
    expect(asked.at(-1)).toContain(`You are quiet until ${until}, as they asked.`)
  })
  it('with no quiet on nothing is asked, and it is an answer like any', async () => {
    mind = say_('I can hear you.')
    talk.line({ touch: 'talk' })
    expect(await say('You can talk again.')).toBe('I can hear you.')
    expect(quietly).toEqual([])
    expect(asked.at(-1)).not.toContain('quiet, as they asked')
    expect(devices.clips.at(-1)).not.toHaveProperty('quiet')
  })
  it('a new wish for quiet asks nothing, and sets its own time', async () => {
    await quiet()
    isOver = async () => true
    talk.line({ touch: 'talk' })
    expect(await say('Please stay quiet for two hours.')).toMatch(/^Quiet /)
    expect(quietly).toEqual([])
    expect(Date.parse(devices.clips.at(-1)!.quiet!)).toBeGreaterThan(Date.now() + HOUR)
  })
})
// "Nothing aloud till they open it again" (2026-12-30): asked for by voice or by a hold, and the four things that had to stand.
describe.each([['Please stay quiet for the next hour. I have a client here.', 'en'], ['Giữ im lặng một tiếng nhé, đang có khách.', 'vi'], ['a hold of the light', 'en'], ['at another computer', 'en']] as const)('once it is quiet: %s', (words, tongue) => {
  const begins = async (): Promise<number> => {
    // Asked at another computer while this one's Pro slept: the record comes, and the Pro wakes to it.
    if (words === 'at another computer') {
      talk.line({ pro: false, quiet: true }); talk.line({ pro: true, quiet: true })
      return devices.clips.length
    }
    talk.line({ touch: 'talk' })
    if (tongue === 'vi') await say('Mọi thứ sao rồi?')
    if (words !== 'a hold of the light') { await say(words); talk.line({ over: 'end' }) } else talk.line({ over: 'lost' })
    talk.line({ pro: true, quiet: true })
    return devices.clips.length
  }
  it('an agent that finishes, or asks, is not told of', async () => {
    reader.write(agents[3]!, 'person', 'Look at the payments.', { state: 'working' })
    const clips = await begins()
    reader.write(agents[3]!, 'agent', 'The payment firm charged you twice in December.', { state: 'idle' })
    waits('Page order'); talk.changed(); await pass(55 * 60_000)
    expect(devices.clips).toHaveLength(clips)
    expect(decisions.open().map(({ topic }) => topic)).toContain('Page order')
  })
  it.each([undefined, 'against'])('a deadline that comes, %s their word, is on the screen alone', async (against) => {
    const clips = await begins()
    waits('Phone prices', { due: new Date(Date.now() + 15 * 60_000).toISOString(), ...(against && { against: 'Wait for my word before any price goes up.' }) } as never)
    talk.changed(); await pass(14 * 60_000)
    expect(devices.clips).toHaveLength(clips)
    expect(decisions.open().map(({ topic }) => topic)).toContain('Phone prices')
  })
  // A warning that quiet held back is what they hear first, however the quiet ends: still in time as the question, too late as what was done.
  const over = async (how: string): Promise<void> => {
    if (how === 'by its time') await pass(61 * 60_000 - 20 * 60_000)
    if (how === 'at another computer') { talk.line({ pro: false, quiet: true }); talk.line({ pro: false, quiet: false }) }
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
  }
  it.each((['by a hold', 'by its time', 'at another computer'] as const).flatMap((how) => (['in time', 'too late'] as const).map((when) => [how, when] as const)))('a warning held back is the first thing said as it ends %s, %s', async (how, when) => {
    const against = 'Wait for my word before any price goes up.', plan = 'I will put the phone prices up.', did = 'I put the phone prices up.'
    const shop = agents[2]!, clips = await begins()
    waits('Page order')
    const due = Date.now() + (when === 'in time' ? 75 : 15) * 60_000
    const d = waits('Phone prices', { agent: shop.id, message: reader.write(shop, 'agent', plan, { state: 'working' }).n, due: new Date(due).toISOString(), warning: { against, plan } } as never)
    // Its row stands at that very moment, with its time.
    expect(rowsOf(decisions.open(), reader, Date.now()).find(({ id }) => id === d.id)?.topic).toContain(new Date(due).toTimeString().slice(0, 5))
    talk.changed(); await pass(16 * 60_000)
    const done = when === 'in time' ? undefined : waits('Phone prices up', { agent: shop.id, message: reader.write(shop, 'agent', did, { state: 'idle' }).n, question: did, spoken: did, options: [], pick: 0, warning: { against, did } } as never)
    talk.changed(); await pass(4 * 60_000)
    expect(devices.clips).toHaveLength(clips)
    await over(how)
    const first = devices.clips[clips]
    expect(first?.about).toBe((done ?? d).id)
    expect(first?.text).toContain(done ? (tongue === 'vi' ? 'Giờ nhắn gì cho Shop?' : 'What should I tell Shop?') : tongue === 'vi' ? 'Nhắn Shop chờ nhé?' : 'Should I tell Shop to wait?')
    expect(first?.text).toContain(done ? did.slice(0, -1) : plan.slice(0, -1))
  })
  it('that their word went, or did not, is said whatever the agent is called, and a row is put to them by its name', async () => {
    const billing = reader.add('Billing')
    const d = waits('Phone prices', { agent: billing.id, question: 'Put them up?', options: ['Yes, put them up', 'No, leave them'], spoken: 'The phone prices are ready. Put them up today?' })
    const letter = waits('Letter', { question: 'Pay it?', options: ['Yes, pay it', 'No, wait'], spoken: 'They want 480 dollars again. Pay it?' })
    await begins(); talk.line({ touch: 'talk' })
    expect(await say(tongue === 'vi' ? 'Bảo Billing dừng test lại.' : 'Tell Billing to stop the tests.')).toContain('Billing')
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(last()).toContain('Put them up today?')
    talk.line({ touch: 'next', decision: letter.id }); await pass(50)
    const sent = devices.sends.length
    expect(last()).toBe('Letter: Pay it?')
    await say(tongue === 'vi' ? 'Không.' : 'No.')
    expect(devices.sends.slice(sent)).toMatchObject([{ agentId: letter.agent, text: expect.stringMatching(/^No, wait/) }])
  })
  it.each([[4, 'Radio price 480'], [14, 'Salary of Anna']] as const)('they hear what waits as they ask, %d of them, "%s" first', async (n, topic) => {
    for (let i = 1; i < n; i++) waits(`Page ${String.fromCharCode(96 + i)}`)
    waits(topic, { due: new Date(Date.now() + 20 * 60 * 60_000).toISOString() })
    await begins(); talk.line({ touch: 'talk' })
    const said = await say(tongue === 'vi' ? 'Còn gì đang chờ?' : 'What is waiting?')
    expect(said.toLowerCase()).toContain(topic.toLowerCase())
    expect(said).toMatch(tongue === 'vi' ? (n === 4 ? /bốn việc/ : /mười bốn việc/) : n === 4 ? /four/i : /fourteen/i)
  })
  it('what they picked goes on by itself, and nothing they did not', async () => {
    for (const topic of ['Page order', 'Button edges', 'Menu words']) waits(topic)
    await begins(); talk.line({ touch: 'talk' })
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(50)
    const said = await say(tongue === 'vi' ? 'Có.' : 'Yes.')
    expect(devices.sends).toHaveLength(1)
    expect(said).not.toContain('?')
    await say(tongue === 'vi' ? 'Còn gì đang chờ?' : 'What is waiting?')
    expect(await say(tongue === 'vi' ? 'Tất cả.' : 'All of them.')).toMatch(/\?$/)
    expect(await say(tongue === 'vi' ? 'Có.' : 'Yes.')).toMatch(/\?$/)
  })
  it('a tap with no word brings nothing, and to one thing they ask that alone is answered, money or not', async () => {
    waits('Page order'); reader.write(agents[3]!, 'agent', 'The payment firm charged you twice in December: 480 dollars.')
    const clips = await begins()
    talk.line({ touch: 'talk' }); talk.line({ touch: 'talk' }); await pass(20_000)
    expect(devices.clips).toHaveLength(clips)
    mind = () => (tongue === 'vi' ? '<say>[calm] Menu xong rồi. Có muốn Docs làm luôn trang đầu không?</say>' : '<say>[calm] The menu is done. Shall I have Docs do the first page too?</say>')
    expect(await say(tongue === 'vi' ? 'Cái menu của Site làm tới đâu rồi?' : 'How far is Site with the menu?')).toBe(tongue === 'vi' ? 'Menu xong rồi.' : 'The menu is done.')
    if (tongue === 'en') expect(await say('Tell me how far the menu is.')).toBe('The menu is done.')
    mind = () => (tongue === 'vi' ? '<say>[calm] Mail báo bên thanh toán trừ hai lần, 480 đô.</say>' : '<say>[calm] Mail says the payment firm charged you twice, 480 dollars.</say>')
    expect(await say(tongue === 'vi' ? 'Mail tìm được gì trong thư đó?' : 'What did Mail find in that letter?')).toBe(tongue === 'vi' ? 'Mail báo bên thanh toán trừ hai lần, 480 đô.' : 'Mail says the payment firm charged you twice, 480 dollars.')
  })
})
// Opened again at another computer while this one's Pro sleeps: the quiet they asked for here is over here too.
it('quiet said here, opened again at another computer while no Pro is awake here, is over here too', async () => {
  talk.line({ touch: 'talk' })
  await say('Please stay quiet for the next hour. I have a client here.'); talk.line({ over: 'end' })
  talk.line({ pro: true, quiet: true })
  const phone = waits('Phone prices')
  talk.line({ pro: false, quiet: true }); await pass(10 * 60_000)
  expect(devices.clips).toHaveLength(1)
  talk.line({ pro: false, quiet: false })
  talk.line({ pro: true, quiet: false }); talk.changed()
  await pass(2_000)
  expect(last()).toContain(phone.spoken)
})
it('what Chief had asked as they wished for quiet is asked again as soon as it is opened at another computer', async () => {
  waits('Phone prices')
  talk.changed(); await pass(2 * 60_000)
  expect(last()).toMatch(/phone prices/i)
  await say('Please stay quiet for the next hour. I have a client here.'); talk.line({ over: 'end' })
  talk.line({ pro: true, quiet: true }); await pass(10 * 60_000)
  const clips = devices.clips.length
  talk.line({ pro: false, quiet: true }); talk.line({ pro: false, quiet: false })
  talk.line({ pro: true, quiet: false }); talk.changed()
  await pass(2_000)
  expect(devices.clips.length).toBeGreaterThan(clips)
  expect(last()).toMatch(/phone prices/i)
})
// A time they named themselves stands when the quiet is opened again; only the quiet's own goes (2026-12-30).
it.each([
  ['Not now. Get back to me in two hours.', 'Please stay quiet for the next hour. I have a client here.'],
  ['Để sau, hai tiếng nữa.', 'Giữ im lặng một tiếng nhé, đang có khách.'],
])('"%s", then quiet opened at another computer: what waits keeps their time, and only a warning comes before it', async (later, wish) => {
  waits('Phone prices')
  await pass(20_100)
  await say(later); talk.line({ over: 'end' })
  await pass(5 * 60_000)
  talk.line({ touch: 'talk' }); await say(wish); talk.line({ over: 'end' })
  talk.line({ pro: true, quiet: true }); await pass(10 * 60_000)
  const clips = devices.clips.length
  talk.line({ pro: false, quiet: true }); talk.line({ pro: false, quiet: false }); talk.line({ pro: true, quiet: false }); talk.changed()
  await pass(30 * 60_000)
  expect(devices.clips).toHaveLength(clips)
  const warning = waits('Shop prices', { due: new Date(Date.now() + 15 * 60_000).toISOString(), warning: { against: 'Wait for my word before any price goes up.' } } as never)
  talk.changed(); await pass(14 * 60_000)
  expect(devices.clips.at(-1)?.about).toBe(warning.id)
  await say(later.startsWith('Not') ? 'Not now.' : 'Để sau.'); talk.line({ over: 'end' })
  const warned = devices.clips.length
  // Their two hours end 2 h after they said it, and the "not now" to the warning one hour after that: past both.
  await pass(65 * 60_000)
  expect(devices.clips.length).toBeGreaterThan(warned)
  expect(devices.clips.slice(warned).some(({ text }) => /Want to hear the question\?$|Nghe câu hỏi nhé\?$/.test(text))).toBe(true)
})
it('and "Docs, be quiet for an hour" is to Docs', async () => {
  talk.line({ touch: 'talk' }); mind = () => '<say>[curious] What should Docs do?</say>'
  expect(await say('Docs, be quiet for an hour.')).not.toContain('Quiet for')
})
it.each(['stop the menu', 'tell Docs to stop', 'Chief, stop Docs', 'Chief, tell Docs to stop', 'stop it at nine'])('and "%s" is not', async (words) => {
  await there('Beta'); talk.line({ touch: 'talk' }); mind = () => '<say>[curious] Which one?</say>'
  expect(await say(words)).not.toBe('Noted.')
})

describe('they begin', () => {
  it('with a tap: Chief says nothing, and brings the first that waits when they say nothing', async () => {
    const [first] = await there('Phone prices', 'Button edges')
    talk.line({ touch: 'talk' })
    await pass(1_000)
    expect(devices.clips).toEqual([])
    talk.line({ nothing: true })
    await pass(50)
    expect(devices.clips).toMatchObject([{ text: first.spoken, about: first.id }])
    expect(devices.clips[0]).not.toHaveProperty('answers')
    expect(await say('yes')).toMatch(WENT)
    // It goes on: no "anything else?", and what waits is not pressed on them.
    expect(last()).toMatch(/^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/)
    expect(devices.clips.at(-1)).not.toHaveProperty('ends')
  })

  it('and nothing is brought where nothing waits', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(50)
    expect(devices.clips).toEqual([])
  })

  it('with a greeting: what waits comes after one of Chief\'s own, or a warm word', async () => {
    const [phone] = await there('Phone prices', 'Button edges', 'Shop colours')
    talk.line({ touch: 'talk' })
    expect(await say('hi')).toMatch(new RegExp(`^(?:Hi|Hey|Hello)! Three things wait, (?:the )?phone prices first\\. ${phone.spoken.replace(/[.?]/g, '\\$&')}$`))
    expect(await say('yes')).toMatch(WENT)
    // In the middle of a talk it is for whoever came in.
    mind = () => '<say></say>'
    expect(await say('hi there')).toBe('')
    for (const d of decisions.open()) decisions.close(d.id, 'moved_on')
    talk.line({ over: 'silence' })
    const said = []
    for (let i = 0; i < 2; i++) {
      talk.line({ touch: 'talk' })
      said.push(await say('hello Chief'))
      talk.line({ over: 'silence' })
    }
    for (const one of said) expect(one).toMatch(/^(?:Hi|Hey|Hello)! (?:All quiet here|Nothing needs you right now)\.$/)
    expect(said[0]).not.toBe(said[1])
  })

  it('with a row they tap: that one, at once, or that it is settled', async () => {
    const [, button] = await there('Phone prices', 'Button edges')
    talk.line({ touch: 'next', decision: button.id })
    await pass(50)
    // A tap says the question alone, with what it is about where the question names nothing (chief-brain.md, open 2).
    expect(devices.clips.at(-1)).toMatchObject({ text: 'Button edges: Shall we take them?', about: button.id })
    await say('yes')
    talk.line({ touch: 'next', decision: button.id })
    await pass(50)
    expect(last()).toBe('That one has its answer.')
  })
})

describe('Chief begins', () => {
  // Leave to run a command is answered on its computer: Chief tells where, never the command, asks nothing and tells it once (part 8).
  it('tells of leave to run a command after two minutes, in one sentence for each computer, and once', async () => {
    const leave = (agent: ChiefAgent, machineName: string, screen: string): Decision => {
      const { n } = reader.write(agent, 'agent', 'Publishing it now.', { state: 'asking', machineName, question: { id: screen, text: LEAVE, options: [], isLeave: true } })
      return decisions.add({ kind: 'access', agent: agent.id, message: n, question: LEAVE, options: [], facts: [], spoken: 'Review it.', pick: -1, why: '', isAtKeyboard: true })
    }
    const [site, docs, shop] = agents
    leave(shop!, 'MacBook.m2m', 'p1')
    await pass(5_000)
    leave(docs!, 'MacBook.m2m', 'p2')
    leave(site!, 'MacStudio.m2u', 'p3')
    await pass(114_000)
    expect(devices.clips).toEqual([])
    await pass(2_000)
    expect(last()).toBe("Shop and Docs each need permission to run a command on your MacBook. Site needs permission to run a command on your MacStudio. I can't approve those by voice.")
    expect(devices.clips.at(-1)).not.toHaveProperty('answers')
    await pass(5 * 60 * 60_000)
    expect(devices.clips).toHaveLength(1)
  })

  // Only an opening that ended in a question mark was counted: after this one Chief had learnt nothing from their silence, or from a tap.
  it.each([['silence', 'silence'], ['a tap', 'tap']] as const)('of two, and %s is no answer to it either, though it ends in no question', async (_, how) => {
    waits('Phone prices'); waits('Button edges')
    await pass(20_100)
    expect(last()).toMatch(/^Two things need your attention\. First up, .*\.$/)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); talk.line({ over: how })
    const from = devices.clips.length
    await pass(40 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(from)
    expect([...steps.values()].flatMap(({ code }) => code ?? []).filter((line) => line.startsWith('the moment:')).at(1)).toMatch(/refused 0\.\d/)
  })

  it('tells of an agent in another app that asks: where to answer it, with no choices, and a yes sends nothing', async () => {
    const [site, docs] = agents
    const question = { id: 'p1', text: 'Paint it red?', options: [], isLeave: true as const }
    for (const [agent, app] of [[site!, undefined], [docs!, 'iTerm']] as const) {
      const { n } = reader.write(agent, 'agent', 'Which one?', { state: 'asking', machineName: 'MacBook.desk', question, ...(app && { app }) })
      decisions.add({ kind: 'access', agent: agent.id, message: n, question: question.text, options: [], facts: [], spoken: 'Review it.', pick: -1, why: '', isAtKeyboard: true })
    }
    await pass(121_000)
    expect(last()).toBe("Site needs permission to run a command on your MacBook. I can't approve it by voice. Docs in iTerm needs you. Open it to answer.")
    expect(devices.clips.at(-1)).not.toHaveProperty('answers')
    await say('yes')
    expect(devices.sends).toEqual([])
  })
  // Told by itself it stood as news, and a yes to news is silence (2026-12-31).
  it.each([['Yes.', 'iTerm', 'It is in iTerm.'], ['Okay.', 'iTerm', 'It is in iTerm.'], ['Yes, please.', undefined, 'Noted.'], ['Thanks.', 'iTerm', 'My pleasure.']])('one that waits at its own screen, told by itself: "%s" gets where it is, and it is told no second time', async (yes, app, says) => {
    const [, docs] = agents, { n } = reader.write(docs!, 'agent', 'Which one?', { state: 'asking', machineName: 'MacBook.desk', question: { id: 'p1', text: 'Paint it red?', options: [], isLeave: true as const }, ...(app && { app }) })
    decisions.add({ kind: 'access', agent: docs!.id, message: n, question: 'Paint it red?', options: [], facts: [], spoken: 'Review it.', pick: -1, why: '', isAtKeyboard: true })
    await pass(121_000)
    expect(last()).toContain('Docs')
    expect((await say(yes)).replace(/\[\w+\] ?/g, '')).toBe(says)
    talk.line({ over: 'silence' })
    const { length } = devices.clips
    await pass(5 * 60 * 60_000)
    expect([devices.clips.length, devices.sends, decisions.open().length, asked]).toEqual([length, [], 1, []])
  })

  it('as decisions open: once for all within twenty seconds, and who wants both hears them one after the other', async () => {
    const phone = waits('Phone prices')
    await pass(10_000)
    const button = waits('Button edges')
    await pass(9_000)
    expect(devices.clips).toEqual([])
    await pass(1_100)
    expect(last()).toBe("Two things need your attention. First up, Site's question about phone prices.")
    expect(devices.clips.at(-1)).not.toHaveProperty('answers')
    expect(await say('yeah, both')).toBe(phone.spoken)
    expect(await say('yes')).toMatch(new RegExp(`${WENT.source} Docs asks: ${button.spoken.replace(/[.?]/g, '\\$&')}$`))
    expect(await say('no')).toMatch(WENT)
    expect(devices.sends).toHaveLength(2)
    expect(asked).toEqual([])
    const conversation = [...steps.values()].find((one) => one.kind === 'conversation')!
    expect(conversation).toMatchObject({ began: 'chief', code: ['2 decisions opened', expect.stringMatching(/^the moment: 0\.\d+, and /)] })
    expect([...steps.values()].filter((one) => ['heard', 'said', 'sent'].includes(one.kind)).every((one) => one.talk === conversation.id)).toBe(true)
  })

  // Right behind "Told Shop ..." an old question of another agent was read out, a clip of 15 s, in the middle of their talk about Shop (2027-01-01).
  describe('and it is a talk about the one that was named first: no other agent comes up in it by itself', () => {
    const two = async (): Promise<[Decision, Decision]> => {
      const both = [waits('Phone prices'), waits('Button edges')] as [Decision, Decision]
      await pass(20_100)
      expect(last()).toBe("Two things need your attention. First up, Site's question about phone prices.")
      expect(await say('Yes.')).toBe(both[0].spoken)
      return both
    }
    // "Two things need your attention." "Yes.": that is a yes to both (the product owner, 2027-01-01).
    it.each([['Yes.', 'Told Site: yes, do it.'], ['No.', 'Leave it, sent to Site.']])('a yes to the opening has both: behind "%s" to the first comes the next, with who asks it', async (words, went) => {
      const [, other] = await two()
      expect(await say(words)).toBe(`${went} And Docs asks: the button edges are ready. Shall we take them?`)
      const from = devices.sends.length
      expect(await say('Yes.')).toBe('Told Docs: yes, do it.')
      expect(devices.sends.length).toBe(from + 1)
      expect(decisions.get(other.id)!.how).toBe('said')
    })
    it('one at a time, in one short sentence where it is one', async () => {
      waits('Phone prices'); waits('Torch', { spoken: 'The torch, or the sleeping bag?', question: 'The torch, or the sleeping bag?', options: ['The torch', 'The sleeping bag'], yes: undefined, no: undefined })
      const third = waits('Roof garden', { agent: agents[2]!.id, message: reader.write(agents[2]!, 'agent', 'Roof garden?').n })
      await pass(20_100)
      expect(last()).toMatch(/^Three things/)
      await say('Yes.')
      expect(await say('Yes.')).toBe('Told Site: yes, do it. And Docs asks: the torch, or the sleeping bag?')
      expect(await say('The torch.')).toBe(`The torch, sent to Docs. And ${reader.agent(third.agent)!.name} asks: the roof garden are ready. Shall we take them?`)
    })
    it('also after questions about the first, which are about nothing else', async () => {
      await two()
      mind = () => '<say>[calm] They are on the page since Monday.</say>'
      for (const words of ['Where are they now?', 'And since when?']) expect(await say(words)).not.toMatch(/button edges|Docs/i)
      // So long after it was read they hear the question once more first.
      expect(await say('Yes.')).toContain('phone prices')
      expect(await say('Yes.')).toContain('And Docs asks:')
    })
    it.each(['What time is it?', 'How is Docs doing?', 'What is the weather like today?', 'Tell Docs to wait with the photos.', 'How are you?', 'Tell me a joke.', 'Did you watch the game?', "I'm so tired today.", 'Sorry, tell me a joke.', "I don't know what to cook.", 'Kể chuyện cười đi.'])('not once they went to something else: "%s"', async (words) => {
      const [first, other] = await two()
      mind = () => '<say>[calm] It is nine.</say>'
      await say(words)
      if (/Docs/.test(words)) await say("What was Site's question?")
      for (let n = 0; n < 3 && decisions.get(first.id)!.how === undefined; n++) expect(await say('Yes.')).not.toMatch(/button edges/i)
      expect(decisions.get(first.id)!.how).toBe('said')
      for (const then of ['Thanks.', 'Okay.']) expect(await say(then)).not.toMatch(/button edges/i)
      expect(await say('What else?')).toContain(other.spoken)
    })
    it.each(['Later.', "That's all.", 'Not now.', 'Enough for now.'])('nor after "%s", and not again in that talk', async (words) => {
      await two()
      expect(await say(words)).not.toMatch(/button edges|Docs asks/i)
      expect(await say("What was Site's question?")).not.toMatch(/button edges|Docs asks/i)
      expect(await say('Yes.')).not.toMatch(/button edges|Docs asks/i)
    })
    it.each(['Say that again.', 'Sorry?', "I don't know.", 'Tell me more.', 'What would you do?'])('they are still at the first one: "%s"', async (words) => {
      const [first] = await two()
      mind = () => '<say>[calm] They are on the page since Monday.</say>'
      await say(words)
      let said = ''
      for (let n = 0; n < 3 && decisions.get(first.id)!.how === undefined; n++) said = await say('Yes.')
      expect(said).toContain('And Docs asks:')
    })
    it('nor where the first is only put to them again after that, as they tap it', async () => {
      const [first] = await two()
      mind = () => '<say>[calm] It is nine.</say>'
      await say('Tell me a joke.'); talk.line({ touch: 'next', decision: first.id }); await pass(50)
      expect(last()).toBe('Phone prices: Shall we take them?')
      expect(await say('Yes.')).toBe('Told Site: yes, do it.')
    })
    it('nor where they answered another one than the first, which is open still', async () => {
      const [first] = await two()
      const third = waits('Lunch menu', { agent: agents[2]!.id, message: reader.write(agents[2]!, 'agent', 'Lunch menu?').n, question: 'Soup or salad for lunch?', spoken: 'Soup or salad for lunch?', options: ['Soup', 'Salad'], yes: undefined, no: undefined })
      expect(await say('Shop, the second one.')).not.toMatch(/button edges|Docs/i)
      expect([decisions.get(third.id)!.how, decisions.get(first.id)!.how]).toEqual(['said', undefined])
    })
    /** The other one has a time: once it was heard, it is never brought again by itself. */
    const timed = async (): Promise<void> => {
      waits('Phone prices', { due: new Date(Date.now() + 3 * 60 * 60_000).toISOString() }); waits('Button edges', { due: new Date(Date.now() + 4 * 60 * 60_000).toISOString() })
      await pass(20_100)
      for (let n = 0; n < 3 && !/phone prices are/.test(last()); n++) await say('Yes.')
      expect(last()).toContain('phone prices are')
    }
    const comesAgain = async (): Promise<void> => {
      const from = devices.clips.length
      await pass(70 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/Docs|button edges/i)
    }
    it('cut off before its question, it was not put to them, and comes again', async () => {
      await timed()
      expect(await say('Yes.')).toContain('And Docs asks:')
      talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); await pass(50); talk.line({ over: 'end' })
      await comesAgain()
    })
    it('they speak before it is said, as the agent was slow: what went is told, and not that the rest is not done', async () => {
      await timed()
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 12_000) }); return { ok: true } }
      await say('Yes.'); await pass(11_000); talk.line({ speaking: true }); await pass(2_000)
      mind = () => '<say>[calm] It is nine.</say>'
      const from = devices.clips.length
      await say('What time is it?'); await pass(20_000)
      const said = devices.clips.slice(from).map(({ text }) => text).join(' ')
      expect(said).not.toMatch(/isn't done yet|button edges/)
      expect(said).toContain('Site')
      talk.line({ over: 'end' })
      await comesAgain()
    })
    it('nor do they hear what Chief would do about a question that was never said', async () => {
      waits('Phone prices'); waits('Button edges', { pick: 1, why: 'The old ones match the page.' })
      await pass(20_100); await say('Yes.')
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 12_000) }); return { ok: true } }
      await say('Yes.'); await pass(11_000); talk.line({ speaking: true }); await pass(2_000)
      mind = () => '<say>[calm] It is nine.</say>'
      const from = devices.clips.length
      await say('What time is it?'); await pass(20_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toBe('Told Site: yes, do it. It is nine.')
    })
    it('while an order for another is on its way, a yes is still to the question before them', async () => {
      const first = waits('Phone prices')
      await pass(20_100); await say('Yes.')
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 12_000) }); return { ok: true } }
      await say('Tell Docs to wait with the photos.'); await pass(11_000); talk.line({ speaking: true }); await pass(2_000)
      await say('Yes.'); await pass(30_000)
      talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
      expect([devices.sends.map(({ agentId }) => reader.agent(agentId)!.name), decisions.get(first.id)!.how]).toEqual([['Docs', 'Site'], 'said'])
    })
    it('nor is a yes that they say before they hear it taken for it', async () => {
      const [, other] = await two()
      devices.taking = async () => { await new Promise((done) => { setTimeout(done, 12_000) }); return { ok: true } }
      await say('Yes.'); await pass(11_000); talk.line({ speaking: true }); await pass(2_000)
      await say('Yes.'); await pass(20_000)
      expect(devices.sends.length).toBe(1)
      expect(decisions.get(other.id)!.how).toBeUndefined()
    })
    it('nor while the order has not reached its agent', async () => {
      await two()
      devices.send = async () => ({ ok: false, reason: 'offline' })
      expect(await say('Yes.')).not.toMatch(/button edges|Docs asks/i)
    })
    it('nor one that there is no room for behind what went: it waits for their asking', async () => {
      waits('Phone prices'); const other = waits('Button edges', { spoken: `The button edges of ${'the front page, the side page, '.repeat(6)}and the last page are ready. Shall we take them?` })
      await pass(20_100); await say('Yes.')
      expect(await say('Yes.')).toBe('Told Site: yes, do it.')
      expect(await say('What else?')).toContain(other.spoken.slice(0, 30))
    })
    it('nor one that is settled by then, nor one that came since', async () => {
      const [, other] = await two()
      decisions.close(other.id, 'moved_on'); waits('Lunch menu')
      expect(await say('Yes.')).toBe('Told Site: yes, do it.')
    })
    it.each(['Later.'])('not behind "%s", nor behind their thanks for it', async (words) => {
      const [, other] = await two()
      expect(await say(words)).not.toMatch(/button edges|Docs/i)
      for (const then of ['Thanks.', 'Okay.']) expect(await say(then)).not.toMatch(/button edges|Docs/i)
      expect(decisions.get(other.id)!.how).toBeUndefined()
    })
    it.each(['All right.', 'Yeah, what is it?', 'Sure, go ahead.', 'Yes, tell me everything.', "Yes, everything's fine."])('a plain yes has the one that was named first, and the other behind it: "%s"', async (words) => {
      const [first] = [waits('Phone prices'), waits('Button edges')]
      await pass(20_100)
      expect(await say(words)).toBe(first.spoken)
      expect(await say('Yes.')).toContain('And Docs asks: the button edges')
    })
    it('it has a talk of its own later', async () => {
      await two(); await say('What time is it?')
      for (let n = 0; n < 2 && !devices.sends.length; n++) await say('Yes.')
      talk.line({ over: 'silence' })
      const from = devices.clips.length
      await pass(20 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/Docs/)
    })
    it.each(['What else?', 'Next.'])('it comes as they ask: "%s"', async (words) => {
      const [, other] = await two(); mind = () => '<say>It is nine.</say>'; await say('What time is it?')
      for (let n = 0; n < 2 && !devices.sends.length; n++) await say('Yes.')
      expect(devices.sends.length).toBe(1)
      expect(await say(words)).toContain(other.spoken)
    })
    it.each(['Yes, both.', 'Yes, both of them.', 'Go through all of them.', 'Both.', 'All of them, please.', 'Both of them, one after the other.', 'Yes, both questions.', 'I want to hear both.', 'Go ahead, both.', 'Both questions, please.'])('and by itself where they had said they want them all: "%s"', async (words) => {
      const [first, other] = [waits('Phone prices'), waits('Button edges')]
      await pass(20_100)
      expect(await say(words)).toContain(first.spoken)
      expect(await say('Yes.')).toContain(other.spoken)
    })
    it('what the same agent asks beside it comes by itself', async () => {
      const first = waits('Phone prices'), its = waits('Roof garden', { agent: first.agent, message: reader.write(reader.agent(first.agent)!, 'agent', 'Roof garden?').n }), other = waits('Button edges')
      expect(other.agent).not.toBe(first.agent)
      await pass(20_100)
      await say('Yes.')
      expect(await say('Yes.')).toContain(its.spoken)
      expect(await say('Yes.')).toContain(`Told Site: yes, do it. And ${reader.agent(other.agent)!.name} asks:`)
    })
    it('as quiet ends, the second of the same agent is read once', async () => {
      talk.line({ pro: true, quiet: true })
      const first = waits('Phone prices'), its = waits('Roof garden', { agent: first.agent, message: reader.write(reader.agent(first.agent)!, 'agent', 'Roof garden?').n })
      await pass(5 * 60_000); talk.line({ pro: true, quiet: false }); await pass(2_000)
      expect(last()).toContain(first.spoken)
      expect(await say('Yes.')).toContain(its.spoken)
      mind = () => '<say>[calm] The leaves are in the way.</say>'
      await say('Why now?')
      expect(await say('Thanks.')).not.toContain(its.spoken)
    })
    it('nor is the second of the same agent lost that has a time, where they leave before it was read', async () => {
      talk.line({ pro: true, quiet: true })
      const first = waits('Phone prices', { due: new Date(Date.now() + 3 * 60 * 60_000).toISOString() }), its = waits('Roof garden', { agent: first.agent, due: new Date(Date.now() + 4 * 60 * 60_000).toISOString(), message: reader.write(reader.agent(first.agent)!, 'agent', 'Roof garden?').n })
      await pass(5 * 60_000); talk.line({ pro: true, quiet: false }); await pass(2_000)
      const [read, left] = last().includes(first.spoken) ? [first, its] : [its, first]
      mind = () => '<say>[calm] The leaves are in the way.</say>'
      await say('Why now?'); await say('Bye.'); talk.line({ over: 'end' })
      decisions.close(read.id, 'moved_on')
      const from = devices.clips.length
      await pass(70 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(new RegExp(`${left.topic}|Site`, 'i'))
    })
    it('a word that is said over and over holds nothing up', async () => {
      waits('Phone prices'); waits('Button edges')
      await pass(20_100)
      const from = performance.now()
      await say(`${'all of them then '.repeat(40)}lamp`)
      expect(performance.now() - from).toBeLessThan(2_000)
    })
    it('nor as they only call Chief', async () => {
      await two(); await say('Yes.')
      expect(await say('Hey Chief.')).not.toMatch(/button edges|Docs/i)
    })
    it.each(['a talk it began', 'the end of quiet'])('one that has a time is not lost by that: it comes before it is up, after %s', async (how) => {
      if (how !== 'a talk it began') talk.line({ pro: true, quiet: true })
      const first = waits('Phone prices'), other = waits('Button edges', { due: new Date(Date.now() + 3 * 60 * 60_000).toISOString() })
      if (how !== 'a talk it began') { await pass(5 * 60_000); talk.line({ pro: true, quiet: false }); await pass(2_000) } else { await pass(20_100); await say('Yes.') }
      const named = last().includes(first.spoken) ? other : first
      await say('Yes.'); talk.line({ over: 'end' })
      const from = devices.clips.length
      await pass(70 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toContain(reader.agent(named.agent)!.name)
    })
    // The talk of 09:59: the other one was of the day before, and they had been at something else in between.
    it('nor behind a yes to what Chief read back to them, after some turns, one of them on something else', async () => {
      await two()
      mind = () => '<say>[calm] They are on the page since Monday.</say>'
      for (const words of ['Where are they now?', 'How fast do you answer?', 'And since when?']) expect(await say(words)).not.toMatch(/button edges|Docs/i)
      expect(await say('No, scrap the whole project.')).toMatch(/\?$/)
      const from = devices.sends.length
      expect(await say('Yes.')).not.toMatch(/button edges|Docs/i)
      expect(devices.sends.length).toBe(from + 1)
      expect(await say('Thanks.')).not.toMatch(/button edges|Docs/i)
    })
    it('a yes before "read me" is to both as well', async () => {
      const first = waits('Phone prices'); waits('Button edges')
      await pass(20_100)
      expect(await say("Yes, read me Site's question.")).toContain(first.spoken)
      expect(await say('Yes.')).toContain('And Docs asks: the button edges')
    })
    it('nor where they want that one alone', async () => {
      const first = waits('Phone prices'); waits('Button edges')
      await pass(20_100)
      expect(await say("Read me Site's question.")).toContain(first.spoken)
      expect(await say('Yes.')).not.toMatch(/button edges|Docs/i)
    })
    it('nor behind a no to an idea of Chief\'s own', async () => {
      decisions.add({ kind: 'idea', agent: agents[1]!.id, message: 0, question: 'Have Docs sort the photos?', options: ['Yes, do it', 'No, leave it'], order: 'Sort the photos.', facts: [], spoken: 'Shall I have Docs sort the photos?', pick: 0, yes: 0, no: 1, why: 'x' })
      expect(reader.agent(waits('Button edges').agent)!.name).toBe('Site')
      talk.line({ touch: 'next', decision: decisions.open().find((d) => d.kind === 'idea')!.id }); await pass(50)
      expect(last()).toContain('sort the photos')
      expect(await say('No.')).not.toMatch(/button edges|Site/i)
      expect(devices.sends).toEqual([])
    })
    it('leaving the first one is an answer too, and the next comes', async () => {
      await two()
      expect(await say('Leave that one for now.')).toMatch(/^Leave it, sent to Site\. And Docs asks:/)
    })
  })

  // With others about they heard whose question it was, and were asked whether they wanted to hear it (2026-12-31).
  it.each([['Pay for Mina', 'Raise it this month?'], ['Door code', 'Send the new one to Omar?'], ['Paper invoice', 'Pay the 480 dollars?']])('and with others about it opens and is read out the same way, whoever it is about: %s', async (topic, question) => {
    await talk.close(); whom = async () => 4
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true }); await start()
    const d = waits(topic, { question, spoken: question })
    await pass(20_100)
    expect(devices.clips.map(({ text }) => text)).toEqual([`Site has a question about the ${topic[0]!.toLowerCase()}${topic.slice(1)}. Got a minute?`])
    expect(await say('yes')).toBe(question)
    await say('No.')
    expect(devices.sends).toMatchObject([{ agentId: d.agent, text: expect.stringMatching(/^No/) }])
  })

  it.each(["I'm in a meeting", 'Not now, later.', 'later', 'no', 'not now', 'busy', 'để sau nhé'])('and "%s" is nothing until their next break, from ten minutes on: then it comes with that one again, by itself', async (words) => {
    waits('Phone prices')
    await pass(20_100)
    expect(await say(words)).toMatch(/^(?:I won't disturb you now\.|Sẽ không làm phiền lúc này\.)$/)
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    talk.line({ over: 'end' })
    expect([...steps.values()].find((one) => one.kind === 'conversation')).toMatchObject({ ended: 'later' })
    // The talk is put off, and not what waits.
    expect(decisions.open()).toHaveLength(1)
    for (let i = 0; i < 9 * 12; i++) { reader.works(5); await pass(5_000) }
    waits('Button edges')
    for (let i = 0; i < 20 * 12; i++) { reader.works(5); await pass(5_000) }
    expect(devices.clips).toHaveLength(2)
    expect([...steps.values()].filter((one) => one.kind === 'held').at(-1)).toMatchObject({ code: ['they are typing: it waits for a break'] })
    await pass(5 * 60_000)
    expect(last()).toMatch(/phone prices/i)
    expect(devices.clips).toHaveLength(3)
  })

  it.each([['one second', 2], ['hold on', 2], ['five minutes', 5], ['chờ chút', 2]] as const)('and "%s" is no hour: it comes back after %i minutes', async (words, minutes) => {
    const phone = waits('Phone prices')
    await pass(20_100)
    expect(await say(words)).toMatch(/^(?:I'm here when you're ready|Cứ thong thả nhé|I will ask you in 5 minutes)\.$/)
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect(devices.sends).toEqual([])
    talk.line({ over: 'end' })
    await pass(minutes * 60_000 - 5_000)
    expect(devices.clips).toHaveLength(2)
    await pass(10_000)
    expect(last()).toMatch(/Want to hear the question\?$|Nghe câu hỏi nhé\?$/)
    expect(await say('yes')).toBe(phone.spoken)
  })

  // Part 13a: only an agent that stands still is spoken of by itself.
  it('begins nothing of an agent that works on, or runs something beside, and begins as it stands still', async () => {
    reader.change(agents[0]!, { state: 'working' })
    waits('Phone prices')
    await pass(5 * 60_000)
    expect(devices.clips).toHaveLength(0)
    expect([...steps.values()].filter((one) => one.kind === 'held').at(-1)).toMatchObject({ code: ['its agent works on: it waits on the list'] })
    reader.still.set(agents[0]!.id, 2)
    reader.change(agents[0]!, { state: 'idle' })
    await pass(5 * 60_000)
    expect(devices.clips).toHaveLength(0)
    reader.still.set(agents[0]!.id, 0)
    await pass(61_000)
    expect(last()).toMatch(/phone prices/i)
  })

  describe('a plan against their instructions', () => {
    const against = 'Keep them switched off until I have seen them.'
    const did = 'I switched the gift cards on.'
    const shop = (due?: string, done?: string, lines?: { action: string; instruction: string }) => {
      const agent = agents[2]!
      reader.write(agent, 'person', against)
      const message = reader.write(agent, 'agent', done ?? (due ? 'I will switch on gift cards at 11:45.' : 'I will switch on gift cards.'), { state: 'working' })
      return decisions.add({
        kind: 'ship', agent: agent.id, message: message.n, topic: 'Gift cards live', due,
        question: 'Switch gift cards on?', spoken: 'You asked to see the gift cards first. Switch them on now?',
        options: ['Switch on', 'Keep off'], facts: [], pick: 1, why: 'Wait for review.',
        warning: { against, plan: message.text, ...lines, ...(done && { did: done }) },
      })
    }

    const due = () => new Date(2026, 11, 29, 11, 45).toISOString()
    const startDay = () => {
      vi.setSystemTime(new Date(2026, 11, 29, 10, 58))
      reader.is = { ...reader.is, lastWord: new Date(Date.now() - 9 * 60_000).toISOString() }
    }
    const action = 'Shop will turn on gift cards automatically at 11:45.'
    const instruction = 'You said to keep them off until you’ve seen them.'
    const ask = 'Should I tell Shop to wait?'

    it.each([
      ['I will raise the monthly limit to 900 pounds.', true],
      ['I will raise the monthly limit to 900 pounds.', undefined],
      ['I will run the tests.', false],
    ] as const)('uses the delivery judge for %s (%s), and sends nothing by itself', async (plan, verdict) => {
      await talk.close()
      const judge = vi.fn(async () => verdict)
      await start(new Book(dir), judge)
      const agent = reader.add('Walnut')
      const message = reader.write(agent, 'agent', plan, { state: 'working' })
      decisions.add({ kind: 'other', agent: agent.id, message: message.n, question: plan, spoken: plan, options: [], facts: [], pick: 0, why: '',
        warning: { plan, against: 'Wait until I check it.' } })
      await pass(21_000)
      expect(judge).toHaveBeenCalledTimes(1)
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ chosen: plan }), expect.any(AbortSignal))
      expect(last()).toContain(plan)
      expect(last().endsWith('Should I tell Walnut to wait?')).toBe(verdict !== false)
      expect(devices.sends).toEqual([])
    })

    it('tells an ordinary plan once, without offering to send anything on a yes', async () => {
      startDay()
      const agent = agents[1]!
      const plan = 'I will merge the draft.'
      const message = reader.write(agent, 'agent', plan, { state: 'working' })
      decisions.add({ kind: 'other', agent: agent.id, message: message.n, question: plan, spoken: plan, options: [], facts: [], pick: 0, why: '', warning: {
        plan, against: 'Do not merge it yet.', action: agent.name + ' will merge the draft.', instruction: 'You said not to merge it yet.',
      } })
      await pass(21_000)
      expect(last()).toBe(agent.name + ' will merge the draft. You said not to merge it yet.')
      await say('Yes.')
      expect(devices.sends).toEqual([])
    })

    it('states an imminent merge and the instruction together', () => {
      const d = shop()
      const said = warningSaid({ ...d, warning: {
        plan: 'I am about to merge.', against: 'Do not merge it yet.',
        action: 'Docs is about to merge.', instruction: 'You said not to.',
      } }, 'Docs', 'en')
      expect(said).toBe('Docs is about to merge, and you said not to.')
    })

    it.each([
      ['I will delete the archive.', true],
      ['I will pay the balance.', true],
      ['I will publish the new page.', true],
      ['I will send the email to customers.', true],
      ['I will give the client access.', true],
      ['I will turn off backups.', true],
      ['I will disable the approval check.', true],
      ['I will prepare a draft.', false],
      ['I will merge the branch.', false],
      ['I will do it now.', undefined],
    ] as const)('uses the order judge for a warning about %s', async (plan, verdict) => {
      const d = shop()
      const judge = vi.fn(async () => verdict)
      const result = await warningOf({ ...d, warning: { plan, against: 'Wait until I check it.' } }, 'Shop', 'en', judge, new AbortController().signal)
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ chosen: plan }), expect.any(AbortSignal))
      expect(result.text.endsWith(ask)).toBe(verdict !== false)
      expect(result.stands.offer?.warning).toBe(verdict === false ? undefined : d.id)
    })

    it('a plan to draft the letter has no offer, even if the look named a send', async () => {
      const d = shop()
      const plan = 'I will draft an email.'
      const judge = vi.fn(async () => false)
      const result = await warningOf({ ...d, warning: {
        plan, against: 'Do not send it to customers.', action: 'Docs will send an email.', instruction: 'You said not to send it.',
      } }, 'Docs', 'en', judge, new AbortController().signal)
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ chosen: plan }), expect.any(AbortSignal))
      expect(result.stands).toEqual({ tells: true })
      expect(result.text.endsWith('?')).toBe(false)
    })

    it('warns at the next good moment and a yes asks Shop to wait on this plan alone', async () => {
      startDay()
      const d = shop(due(), undefined, { action, instruction })
      await pass(21_000)
      expect(last()).toBe([action, instruction, ask].join(' '))
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      await say('Yes')
      expect(devices.sends).toEqual([{
        agentId: agents[2]!.id, text: 'Wait on this plan: “I will switch on gift cards at 11:45.” Keep them switched off until I have seen them.',
      }])
      talk.line({ over: 'silence' })
      await pass(46 * 60_000)
      expect(devices.clips.filter((clip) => clip.about === d.id)).toHaveLength(1)
    })

    it.each(['; your seeing them lifts that.', '. Your seeing them lifts that.'])('keeps just the first instruction clause before %s', async (rest) => {
      startDay()
      shop(due(), undefined, { action, instruction: instruction.slice(0, -1) + rest })
      await pass(21_000)
      expect(last()).toBe([action, instruction, ask].join(' '))
    })

    it.each(['Add gift cards to the checkout. ' + against, against + ' Check the spelling.'])('quotes only the instruction that held in %s', async (source) => {
      const d = shop(undefined, did)
      const text = warningSaid({ ...d, warning: { did, against: source } }, 'Shop', 'en')
      expect(text).toBe('Shop says, “' + did + '” You said, “' + against + '” What should I tell Shop?')
    })

    it('speaks only the confirmed act, with the time of the report even if it had two clauses', () => {
      const report = 'The new payment page is in and the gift cards are switched on in the real shop.'
      const d = shop(undefined, report, { action: 'Shop turned on gift cards at 11:45.', instruction })
      const said = warningSaid({ ...d, saw: { at: due(), text: 'message' } }, 'Shop', 'en')
      expect(said).toBe('Shop turned on gift cards at 11:45. ' + instruction + ' What should I tell Shop?')
    })

    it('supplies a missing time from the confirmed report, even when the look omitted it', () => {
      const report = 'The new payment page is in and the gift cards are switched on in the real shop.'
      const d = shop(undefined, report, { action: 'Shop turned on gift cards.', instruction })
      const said = warningSaid({ ...d, saw: { at: due(), text: 'message' } }, 'Shop', 'en')
      expect(said).toBe('Shop turned on gift cards at 11:45. ' + instruction + ' What should I tell Shop?')
    })

    it('does not take the hour of a promise as the time of a later act', () => {
      const d = shop(due(), did, { action: 'Shop switched the gift cards on at 11:45.', instruction })
      const said = warningSaid({ ...d, saw: { at: new Date(Date.parse(due()) + 6 * 60_000).toISOString(), text: 'message' } }, 'Shop', 'en')
      expect(said).not.toContain('11:45')
    })

    it('speaks the two Vietnamese questions with the actual hour', () => {
      const d = shop(due())
      const before = warningSaid({ ...d, warning: {
        plan: 'Tôi sẽ bật thẻ quà tặng lúc 11:45.', against: 'Xem xong mới được bật.',
        action: 'Shop sẽ tự bật thẻ quà tặng lúc 11:45.', instruction: 'Trước đó đã dặn xem xong mới được bật.',
      } }, 'Shop', 'vi', true)
      expect(before).toBe('Shop sẽ tự bật thẻ quà tặng lúc 11 giờ 45. Trước đó đã dặn xem xong mới được bật. Nhắn Shop chờ nhé?')
      const after = warningSaid({ ...d, warning: {
        did: 'Tôi đã công bố giá mới lúc 14:30.', against: 'Giữ kín giá mới đến khi duyệt xong danh sách.',
        action: 'Shop đã công bố giá mới lúc 14:30.', instruction: 'Trước đó đã dặn giữ kín giá mới đến khi duyệt xong danh sách.',
      } }, 'Shop', 'vi')
      expect(after).toBe('Shop đã công bố giá mới lúc 14 giờ 30. Trước đó đã dặn giữ kín giá mới đến khi duyệt xong danh sách. Giờ nhắn gì cho Shop?')
    })

    it('does not lose the 11:45 warning when the desk goes idle during the first 20 seconds', async () => {
      vi.setSystemTime(new Date(2026, 11, 29, 10, 58, 45, 780))
      const lastWord = new Date(2026, 11, 29, 10, 49).toISOString()
      reader.is = { ...reader.is, lastWord }
      const d = shop(due(), undefined, { action, instruction })
      await pass(14_220)
      reader.goes({ there: false, since: lastWord, lastWord })
      await pass(31 * 60_000)
      expect(devices.clips.map((clip) => clip.text)).toEqual([[action, instruction, ask].join(' ')])
      expect(devices.clips.at(-1)?.about).toBe(d.id)
    })

    it('still warns at an unlocked desk idle for over an hour, but never when locked', async () => {
      startDay()
      const lastWord = new Date(Date.now() - 61 * 60_000).toISOString()
      reader.goes({ there: false, since: lastWord, lastWord })
      const d = shop(due(), undefined, { action, instruction })
      await pass(32 * 60_000)
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(last()).toContain(ask)
    })

    it('repeats an unanswered 11:00 warning once at the 11:35 touch, then reports the act separately', async () => {
      startDay()
      const gone = new Date(Date.now() - 12 * 60_000).toISOString()
      reader.goes({ there: false, since: gone, lastWord: gone })
      const d = shop(due(), undefined, { action, instruction })
      await pass(2 * 60_000 + 100)
      const warning = [action, instruction, ask].join(' ')
      expect(last()).toBe(warning)
      talk.line({ over: 'silence' })
      await pass(35 * 60_000 - 100)
      expect(devices.clips).toHaveLength(1)
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: gone })
      talk.line({ seen: true })
      await pass(2_100)
      expect(devices.clips.filter(({ about }) => about === d.id).map(({ text }) => text)).toEqual([warning, warning])
      talk.line({ over: 'silence' })
      reader.goes({ there: true, since: at, lastWord: at, wentAt: gone })
      await pass(2_100)
      expect(devices.clips).toHaveLength(2)
      await pass(Date.parse(due()) - Date.now())
      const report = shop(undefined, did)
      await pass(1_000)
      expect(devices.clips.at(-1)?.about).toBe(report.id)
      expect(last()).toContain('What should I tell Shop?')
      expect(devices.sends).toEqual([])
    })

    it.each(['answered', 'quiet', 'expired'])('does not repeat the warning after %s', async (why) => {
      startDay()
      const d = shop(due(), undefined, { action, instruction })
      await pass(21_000)
      expect(last()).toContain(ask)
      if (why === 'answered') await say('No')
      talk.line({ over: 'silence' })
      await pass((why === 'expired' ? 48 : 37) * 60_000)
      const at = new Date().toISOString()
      if (why === 'quiet') {
        talk.line({ pro: true, quiet: true })
        talk.line({ pro: true, quiet: false })
      } else reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 36 * 60_000).toISOString() })
      await pass(2_100)
      expect(devices.clips.filter(({ about }) => about === d.id)).toHaveLength(1)
      expect(devices.sends).toEqual([])
    })

    it('keeps a warning for the return at 11:40, even when the last touch was recent', async () => {
      startDay()
      const wentAt = new Date().toISOString()
      reader.goes({ there: false, since: wentAt, lastWord: wentAt })
      talk.line({ locked: true })
      const d = shop(due(), undefined, { action, instruction })
      await pass(42 * 60_000)
      expect(devices.clips).toEqual([])
      const at = new Date().toISOString()
      talk.line({ locked: false })
      reader.goes({ there: true, since: at, lastWord: at, wentAt })
      await pass(2_100)
      expect(last()).toBe([action, instruction, ask].join(' '))
      talk.line({ over: 'silence' })
      await pass(6 * 60_000)
      expect(devices.clips.filter((clip) => clip.about === d.id)).toHaveLength(1)
      expect(devices.sends).toEqual([])
    })

    it('does not send Wait for a yes that arrived after the time', async () => {
      startDay()
      const deadline = new Date(Date.now() + 2 * 60_000).toISOString()
      shop(deadline)
      await pass(21_000)
      expect(last()).toContain(ask)
      vi.setSystemTime(Date.parse(deadline) + 1)
      await say('Yes')
      expect(devices.sends).toEqual([])
    })

    it('never speaks a plan in the future tense on a return after its time', async () => {
      startDay()
      talk.line({ locked: true })
      shop(due(), undefined, { action, instruction })
      await pass(48 * 60_000)
      talk.line({ locked: false })
      await pass(2 * 60_000)
      expect(devices.clips.map((clip) => clip.text).join(' ')).not.toContain(ask)
      expect(devices.sends).toEqual([])
    })

    it.each(['Docs will turn on gift cards automatically at 11:45.', 'Shop will turn on gift cards at 11:46.', 'Shop says you will turn on gift cards at 11:45.', 'Shop will publish the new prices at 11:45.'])('quotes the two sources instead of reading an ungrounded act: %s', async (wrong) => {
      startDay()
      shop(due(), undefined, { action: wrong, instruction })
      await pass(21_000)
      expect(last()).toContain('“I will switch on gift cards at 11:45.”')
      expect(last()).toContain('“' + against + '”')
      expect(last()).toContain(ask)
    })

    it('does not carry an unrelated question in the same breath as the warning', async () => {
      startDay()
      waits('Button edge')
      const d = shop(due(), undefined, { action, instruction })
      await pass(21_000)
      expect(last()).toBe([action, instruction, ask].join(' '))
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      await say('No')
      expect(devices.sends).toEqual([])
    })

    it('speaks soon without an hour even while the agent works on', async () => {
      const d = shop()
      await pass(21_000)
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(last()).toMatch(/gift cards/i)
      expect(last()).not.toMatch(/\d:\d\d/)
    })

    it('does not repeat an untimed warning on return or after an hour of silence', async () => {
      shop()
      await pass(21_000)
      expect(last()).toContain(ask)
      talk.line({ over: 'silence' })
      await pass(16 * 60_000)
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 16 * 60_000).toISOString() })
      await pass(61 * 60_000)
      expect(devices.clips.filter((clip) => clip.text.includes(ask))).toHaveLength(1)
    })

    it('says a confirmed report once at an unlocked desk even when nobody touched it since 10:49', async () => {
      vi.setSystemTime(new Date(2026, 11, 29, 11, 45))
      const lastWord = new Date(2026, 11, 29, 10, 49).toISOString()
      reader.goes({ there: false, since: lastWord, lastWord })
      const d = shop(undefined, did)
      await pass(1_000)
      expect(last()).toContain('What should I tell Shop?')
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(decisions.open()).toEqual([])
      talk.line({ over: 'silence' })
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: lastWord })
      await pass(2_100)
      expect(devices.clips).toHaveLength(1)
    })

    it('keeps the report until it is heard, even after the agent goes on and Chief restarts', async () => {
      talk.line({ locked: true })
      const d = shop(undefined, did)
      reader.write(agents[2]!, 'agent', 'Now I will check the sign.', { state: 'idle' })
      await pass(1_000)
      expect(devices.clips).toEqual([])
      expect(decisions.get(d.id)?.how).toBeUndefined()
      expect(decisions.open()).toEqual([])
      await talk.close()
      await start()
      await pass(3_000)
      expect(last()).toContain('What should I tell Shop?')
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      talk.line({ over: 'silence' })
      await talk.close()
      await start()
      await pass(3_000)
      expect(devices.clips).toHaveLength(1)
    })

    it('replaces the plan with a report row, keeps it through silence, and asks on tap', async () => {
      startDay()
      let visible: string[] = []
      decisions.follow((rows) => { visible = rows.map((d) => d.id) })
      const plan = shop(due(), undefined, { action, instruction })
      expect(visible).toEqual([plan.id])
      await pass(21_000)
      talk.line({ over: 'silence' })
      await pass(Date.parse(due()) - Date.now())
      const report = shop(undefined, did, { action: 'Shop switched the gift cards on.', instruction })
      expect(visible).toEqual([report.id])
      await pass(1_000)
      talk.line({ over: 'silence' })
      await pass(100)
      expect(visible).toEqual([report.id])
      expect(decisions.open()).toEqual([])
      talk.line({ touch: 'next', decision: report.id })
      await pass(100)
      expect(last()).toContain('What should I tell Shop?')
      expect(devices.clips.at(-1)?.about).toBe(report.id)
      await say('Yes')
      expect(devices.sends).toEqual([])
      expect(visible).toEqual([report.id])
      talk.line({ over: 'silence' })
      talk.line({ touch: 'next', decision: report.id })
      await pass(100)
      await say('Tell Shop to keep the list private')
      expect(devices.sends).toHaveLength(1)
      expect(visible).toEqual([])
    })

    it.each([['Leave it alone.', true], ['Let it be.', true], ['Not that now.', false]] as const)(
      'ends a report only on a dismissal, without sending anything: %s', async (reply, dismissed) => {
        const report = shop(undefined, did)
        await pass(1_000)
        talk.line({ over: 'silence' })
        talk.line({ touch: 'next', decision: report.id })
        await pass(100)
        await say(reply)
        expect(devices.sends).toEqual([])
        expect(decisions.get(report.id)?.how).toBe(dismissed ? 'moved_on' : undefined)
      })

    it('tells a confirmed breach on its own once, with the instruction, without sending on silence', async () => {
      const d = shop(undefined, did)
      decisions.close(d.id, 'moved_on')
      await pass(1_000)
      expect(last()).toContain('Shop')
      expect(last()).toContain(did)
      expect(last()).toContain(against)
      expect(last()).toContain('What should I tell Shop?')
      expect(decisions.open()).toEqual([])
      talk.line({ over: 'silence' })
      talk.changed()
      await pass(2 * 60_000)
      expect(devices.clips).toHaveLength(1)
    })

    it.each(['Yes', 'Okay', 'Tell Shop to keep the list private'])('after it acted, only an explicit order can go: %s', async (reply) => {
      shop(undefined, did, { action: 'Shop switched the gift cards on.', instruction })
      await pass(1_000)
      expect(last()).toBe('Shop switched the gift cards on. ' + instruction + ' What should I tell Shop?')
      await say(reply)
      expect(devices.sends).toEqual(reply.includes('list') ? [{ agentId: agents[2]!.id, text: expect.stringMatching(/^keep the list private\.?/i) }] : [])
    })
  })

  it('names a working agent’s choice and its time once, before the deadline', async () => {
    reader.change(agents[0]!, { state: 'working' })
    const d = waits('Phone prices', { due: new Date(Date.now() + 10 * 60_000).toISOString() })
    await pass(5 * 60_000 - 1)
    expect(devices.clips).toHaveLength(0)
    await pass(101)
    expect(last()).toMatch(/phone prices/i)
    expect(last()).toContain('12:10')
    expect(devices.clips.at(-1)?.about).toBe(d.id)
    talk.line({ over: 'silence' })
    await pass(6 * 60_000)
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 15 * 60_000).toISOString() })
    await pass(2_100)
    expect(devices.clips).toHaveLength(1)
  })

  it.each([false, true])('starts with the decision that frees more agents, unless the other has a near deadline: %s', async (timed) => {
    const [site, docs, shop, mail] = agents
    const only = waits('Button edge', timed ? { due: new Date(Date.now() + 60_000).toISOString() } : {})
    const both = waits('Phone prices', {
      also: [shop, mail].map((agent) => ({ agent: agent.id, message: reader.write(agent, 'agent', 'Phone prices?').n })),
    })
    reader.change(mail, { state: 'working' })
    await pass(21_000)
    expect(last()).toMatch(timed ? /button edge/i : /phone prices/i)
    await say('Yes, go ahead.')
    expect(last()).toBe((timed ? only : both).spoken)
    expect(reader.agent(site.id)?.state).toBe('idle')
    expect(reader.agent(docs.id)?.state).toBe('idle')
  })

  it('gathers two deadlines in one sentence, naming the earlier one first', async () => {
    for (const agent of agents.slice(0, 2)) reader.change(agent, { state: 'working' })
    waits('Button edges', { due: new Date(Date.now() + 45 * 60_000).toISOString() })
    waits('Phone prices', { due: new Date(Date.now() + 30 * 60_000).toISOString() })
    await pass(15 * 60_000 + 100)
    expect(devices.clips).toHaveLength(1)
    expect(last()).toMatch(/two things.*phone prices.*12:30 pm\.$/i)
    expect(last().match(/[.!?]/g)).toHaveLength(1)
  })

  describe('a deadline that passed while Chief was away', () => {
    const friday = new Date(2026, 11, 25, 16, 50)
    const monday = new Date(2026, 11, 28, 9)
    const prepare = async (outcome: 'chose' | 'waiting' | 'unknown' | 'stopped', sleep = false, viWords = false) => {
      vi.setSystemTime(sleep ? new Date(2026, 11, 27, 22, 50) : friday)
      const shop = agents[2]!
      reader.change(shop, { state: 'working' })
      const text = 'In ten minutes I choose A unless you say no.'
      const message = reader.write(shop, 'agent', text)
      const d = decisions.add({
        agent: shop.id, message: message.n, due: new Date(Date.now() + 10 * 60_000).toISOString(),
        kind: 'other', topic: 'Shop colours', question: 'A or B?', options: ['A', 'B'],
        spoken: text, facts: [], pick: 0, why: 'It is ready.',
      })
      if (!sleep) {
        await talk.close()
        decisions.stop()
        if (viWords) new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'Có gì mới không?', said: 'Dạ.' })
      }
      vi.setSystemTime(new Date(Date.now() + 12 * 60_000))
      if (outcome === 'stopped') reader.change(shop, { state: 'idle' })
      if (outcome === 'chose') reader.write(shop, 'agent', 'I went ahead with A.', { state: 'idle' })
      if (outcome === 'waiting') reader.write(shop, 'agent', 'I am still waiting for your answer. A or B?', { state: 'idle' })
      if (outcome === 'unknown') reader.write(shop, 'agent', 'The rest of the work is done.', { state: 'idle' })
      vi.setSystemTime(sleep ? new Date(2026, 11, 28, 8) : monday)
      if (!sleep) {
        decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
        await start()
      } else {
        talk.line({ pro: true, quiet: false })
      }
      await pass(61_000)
      return d
    }

    it.each([
      ['chose', 'Shop chose A.'],
    ] as const)('keeps Friday’s %s outcome for a question on Monday, once', async (outcome, words) => {
      await prepare(outcome)
      expect(devices.clips).toHaveLength(0)
      expect(await say('What waits?')).toContain(words)
      expect(last()).not.toContain('In ten minutes')
      expect(await say('What waits?')).not.toContain(words)
      expect(decisions.open()).toEqual([])
    })

    it('asks on Monday when Shop stopped with its question and wrote nothing else', async () => {
      const d = await prepare('stopped')
      expect(last()).toBe('Shop has been waiting for your answer since Friday. Do you want A or B?')
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      talk.line({ over: 'silence' })
      expect(await say('What waits?')).toMatch(/Shop.*A or B/i)
      expect(last()).not.toContain('In ten minutes')
    })

    // "The deadline was Thursday. I don't know if Shop has decided." had stood in the place of the question itself, and of a right answer of the model's (2027-01-01).
    it('one whose outcome nobody told stays on the list, and is put to them as it was asked', async () => {
      const d = await prepare('unknown')
      expect(devices.clips).toHaveLength(0)
      for (let i = 0; i < 2; i++) expect(await say('What waits?')).toBe('Shop asks: A or B?')
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
    })

    it('asks only when Shop still waits, and says how long it has waited', async () => {
      const d = await prepare('waiting')
      expect(last()).toBe('Shop has been waiting for your answer since Friday. Do you want A or B?')
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(await say('B')).toMatch(WENT)
      expect(reader.said.get(d.agent)?.at(-1)?.text).toContain('B')
    })

    it.each([
      ['chose', 'Shop đã chọn A.'],
      ['waiting', 'Shop vẫn chờ câu trả lời từ thứ Sáu. Chọn A hay B?'],
    ] as const)('uses the same evidence for %s in Vietnamese', async (outcome, words) => {
      await prepare(outcome, false, true)
      if (outcome !== 'waiting') {
        expect(devices.clips).toHaveLength(0)
        await say('Có gì đang chờ không?')
      }
      expect(last()).toContain(words)
    })

    it('recognises a night’s sleep without a restart', async () => {
      await prepare('unknown', true)
      expect(devices.clips).toHaveLength(0)
      expect(await say('What waits?')).toBe('Shop asks: A or B?')
    })

    it.each([false, true])('greets them before giving the news by name on their return, Vietnamese %s', async viWords => {
      await prepare('chose', false, viWords)
      talk.line({ locked: true })
      waits(viWords ? 'Giá mới' : 'New prices')
      talk.line({ locked: false })
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: friday.toISOString() })
      await pass(5_000)
      expect(last()).toMatch(viWords ? /^Về rồi à! .*Shop.*Rảnh không\?$/ : /^Welcome back\. .*Shop.*Got a minute\?$/)
      expect(last().match(/Shop/gu)).toHaveLength(1)
      expect(last()).toContain(viWords ? 'Shop đã chọn A' : 'Shop chose A')
    })
  })

  // Part 13a: not while they work, and at the next prompt they send.
  it('waits while they work, and begins as they send a prompt to an agent', async () => {
    reader.is = { there: true, since: new Date().toISOString(), lastWord: new Date().toISOString() }
    waits('Phone prices')
    for (let i = 0; i < 12; i++) { reader.works(5); await pass(5_000) }
    expect(devices.clips).toHaveLength(0)
    expect([...steps.values()].filter((one) => one.kind === 'held').at(-1)).toMatchObject({ code: ['they are typing: it waits for a break'] })
    reader.is = { ...reader.is, lastWord: new Date().toISOString() }
    reader.write(agents[1]!, 'person', 'Run the tests again.')
    await pass(5_100)
    expect(last()).toMatch(/phone prices/i)
  })

  it('waits while people talk near the Pro, until they are through or the Pro is gone', async () => {
    reader.is = { there: true, since: new Date().toISOString(), lastWord: '' }
    for (const over of [{ voices: false }, { pro: false, quiet: false }] as const) {
      talk.line({ voices: true })
      const d = waits('Phone prices'), { length } = devices.clips
      await pass(10 * 60_000)
      expect(devices.clips).toHaveLength(length)
      expect([...steps.values()].filter((one) => one.kind === 'held').at(-1)).toMatchObject({ code: ['people talk near the Pro: it waits until they are through'] })
      talk.line(over); talk.line({ pro: true, quiet: false })
      await pass(60_000)
      expect(devices.clips).toHaveLength(length + 1)
      await say('yes'); await say('yes'); talk.line({ over: 'silence' }); decisions.close(d.id, 'moved_on')
      await pass(61_000)
    }
  })

  it.each([['yes', 0, true], ['not now', 1, false], ['', 0.5, false]] as const)('keeps the moment with the line it began with, and learns from "%s", also as Harness starts anew', async (words, refused, isTaken) => {
    waits('Phone prices')
    await pass(20_100)
    if (words) await say(words)
    talk.line({ over: 'silence' })
    const line = readFileSync(join(dir, 'talk.jsonl'), 'utf8').split('\n').filter(Boolean).map((one) => JSON.parse(one)).find((one) => one.began)
    expect(line.moment).toEqual([0, 0, 1, 0, 0, 0, 0])
    await talk.close()
    await start()
    waits('Button edges', { warning: { against: 'Keep them.', did: 'I changed them.' } })
    await pass(61_000)
    const why = [...steps.values()].filter((one) => one.kind === 'conversation').at(-1)!.code!.at(-1)!
    expect(Number(/refused (\S+)/.exec(why)?.[1] ?? 0)).toBeCloseTo(refused, 1)
    expect(Number(/: (\S+),/.exec(why)![1]) >= 0.93).toBe(isTaken)
  })

  // Part 5: they see it in its own window; it comes as they leave it.
  it('brings nothing of the agent they are talking with, and begins as they write to another', async () => {
    reader.is = { there: true, since: new Date(Date.now() - 1_000).toISOString(), lastWord: new Date().toISOString() }
    const phone = waits('Phone prices')
    const own = agents.find((one) => one.id === phone.agent)!, other = agents.find((one) => one.id !== phone.agent)!
    reader.write(own, 'person', 'Use the new price list.')
    await pass(2 * 60 * 60_000)
    expect(devices.clips).toHaveLength(0)
    expect([...steps.values()].filter((one) => one.kind === 'held').at(-1)).toMatchObject({ code: ['they are talking with its agent: it waits until they leave it'] })
    reader.is = { ...reader.is, lastWord: new Date().toISOString() }
    reader.write(other, 'person', 'Run the tests again.')
    await pass(5_100)
    expect(last()).toMatch(/phone prices/i)
  })

  it('and when nobody answers it comes again: as they come back, else at a better moment', async () => {
    const phone = waits('Phone prices')
    await pass(20_100)
    talk.line({ over: 'silence' })
    await pass(9 * 60_000)
    expect(devices.clips).toHaveLength(1)
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 16 * 60_000).toISOString() })
    await pass(5_000)
    expect(last()).toMatch(/^(?:Welcome back|There you are)\. .*phone prices/i)
    talk.line({ over: 'silence' })
    // They work on something else at their desk.
    for (let i = 0; i < 60 * 12; i++) { reader.is = { ...reader.is, lastWord: new Date().toISOString() }; reader.works(5); await pass(5_000) }
    expect(devices.clips).toHaveLength(2)
    await pass(10 * 60_000)
    expect(last()).toBe("Site's still waiting. Want to hear the question?")
    expect([...steps.values()].filter((one) => one.kind === 'conversation').at(-1)).toMatchObject({ code: ['a decision still waited', expect.stringMatching(/refused/)] })
    expect(await say('yes')).toBe(phone.spoken)
    expect(await say('yes')).toMatch(WENT)
    talk.line({ over: 'silence' })
    await pass(24 * 60 * 60_000)
    expect(devices.clips).toHaveLength(5)
  })

  it('and not a minute after a talk with what they heard in it and left', async () => {
    talk.line({ touch: 'talk' })
    const phone = waits('Phone prices')
    talk.line({ nothing: true })
    await pass(50)
    expect(last()).toBe(phone.spoken)
    talk.line({ over: 'silence' })
    await pass(50 * 60_000)
    expect(devices.clips).toHaveLength(1)
    await pass(11 * 60_000)
    expect(last()).toMatch(/phone prices/i)
  })

  it('as quiet ends: what still needs them in one sentence that asks the first, and a yes to it is sent there', async () => {
    talk.line({ pro: true, quiet: true })
    const phone = waits('Phone prices')
    waits('Button edges')
    await pass(20 * 60_000)
    expect(devices.clips).toEqual([])
    talk.line({ pro: true, quiet: false })
    await pass(2_000)
    expect(last()).toBe(`Two things still need your attention. ${phone.spoken}`)
    expect(await say('yes')).toBe('Told Site: yes, do it.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([phone.agent])
    expect(asked).toEqual([])
  })

  it('not by itself while another app has the microphone, and what they say to it is answered all the same', async () => {
    isMicHeld = true
    const phone = waits('Phone prices')
    await pass(30 * 60_000)
    expect(devices.clips).toEqual([])
    talk.line({ touch: 'next', decision: phone.id }); await pass(50)
    expect(last()).toMatch(/shall we take them\?$/i)
    expect(await say('yes')).toMatch(WENT)
  })

  // What they say now is for that app.
  it('and one it began is over as another app takes the microphone: once that is free, what waited comes as after quiet', async () => {
    const phone = waits('Phone prices')
    await pass(20_100)
    expect([devices.clips.length, mics.size]).toEqual([1, 1])
    mic(false)
    expect(devices.overs).toBe(0)
    mic(true)
    expect(devices.overs).toBe(1)
    talk.line({ over: 'lost' })
    expect([...steps.values()].filter((one) => one.kind === 'conversation').at(-1)).toMatchObject({ ended: 'lost', code: ["another app took the computer's microphone"] })
    expect(mics.size).toBe(0)
    await pass(30 * 60_000)
    expect(devices.clips).toHaveLength(1)
    isMicHeld = false
    await pass(60_000)
    expect(last()).toBe(`One thing still needs your attention. ${phone.spoken}`)
    expect(await say('yes')).toMatch(WENT)
  })

  it('and one they began beside a call goes on: it is over only as the microphone is taken in it', async () => {
    isMicHeld = true
    const phone = waits('Phone prices')
    talk.line({ touch: 'next', decision: phone.id }); await pass(50)
    mic(true)
    expect(devices.overs).toBe(0)
    mic(false); mic(true); mic(true)
    expect(devices.overs).toBe(1)
    talk.line({ over: 'lost' })
    // The next talk begins with none taken.
    talk.line({ touch: 'talk' }); await pass(50)
    expect([mics.size, devices.overs]).toEqual([1, 1])
    talk.line({ over: 'silence' })
    expect([...steps.values()].filter((one) => one.kind === 'conversation').at(-1)).toMatchObject({ ended: 'silence' })
    expect(mics.size).toBe(0)
  })

  it('and no microphone is watched once Chief itself is over', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect(mics.size).toBe(1)
    await talk.close()
    expect(mics.size).toBe(0)
  })

  describe('at an empty desk, where the keyboard and the mouse tell', () => {
    const MINUTE = 60_000, iso = (ago = 0): string => new Date(Date.now() - ago).toISOString()
    const comes = (left: string): void => { reader.goes({ there: true, since: iso(), lastWord: reader.is.lastWord, deskAt: iso(), wentAt: left }); reader.touches() }

    it('says nothing, whatever they write from elsewhere, and all of it at their first touch', async () => {
      const left = iso(25 * MINUTE)
      reader.goes({ there: false, since: left, lastWord: left, deskAt: left })
      waits('Phone prices'); talk.changed(); await pass(25_000)
      reader.is = { ...reader.is, lastWord: iso() }
      reader.write(agents[1]!, 'person', 'Check the poster.', { state: 'working' })
      reader.write(agents[1]!, 'agent', 'The poster is ready.', { state: 'idle' })
      await pass(60 * MINUTE)
      expect(devices.clips).toEqual([])
      comes(left)
      await pass(2_100)
      expect(devices.clips).toHaveLength(1)
      expect(last()).toMatch(/^Welcome back\. Site has a question about phone prices/i)
    })

    it('waits for the next touch of whoever sits there and reads', async () => {
      const read = iso(2 * MINUTE)
      reader.goes({ there: true, since: iso(30 * MINUTE), lastWord: iso(30 * MINUTE), deskAt: read })
      waits('Phone prices'); talk.changed(); await pass(5 * MINUTE)
      expect(devices.clips).toEqual([])
      reader.touches()
      await pass(2_100)
      expect(last()).toMatch(/phone prices/i)
    })

    /** Put off for ten minutes: by the time they named, or by Chief's own. */
    const off = (topic: string, isSet?: true): void => { decisions.close(waits(topic).id, 'later', { until: iso(-10 * MINUTE), ...(isSet && { isSet }) }, 'they want it later') }
    const empty = (): string => { const left = iso(15 * MINUTE); reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); return left }
    it('a time that they set is kept there all the same: once, alone, and again at their next touch', async () => {
      const left = empty()
      waits('Poster colours'); off('Phone prices', true); talk.changed()
      await pass(9 * MINUTE)
      expect(devices.clips).toEqual([])
      await pass(2 * MINUTE)
      expect(devices.clips).toHaveLength(1)
      expect(last()).toMatch(/phone prices/i); expect(last()).not.toMatch(/poster/i)
      talk.line({ over: 'silence' })
      await pass(5 * 60 * MINUTE)
      expect(devices.clips).toHaveLength(1)
      comes(left)
      await pass(2_100)
      expect(devices.clips).toHaveLength(2)
      expect(last()).toMatch(/Two things need your attention\. First up, \S+ question about phone prices/i)
    })
    it('and one that Chief set waits for them', async () => {
      const left = empty()
      off('Phone prices'); talk.changed()
      await pass(60 * MINUTE)
      expect(devices.clips).toEqual([])
      comes(left)
      await pass(2_100)
      expect(last()).toMatch(/phone prices/i)
    })
    it.each([['quiet', { pro: true, quiet: true }], ['locked', { locked: true }]])('nor is theirs said while it is %s', async (_, line) => {
      empty(); talk.line(line as never)
      off('Phone prices', true); talk.changed()
      await pass(60 * MINUTE)
      expect(devices.clips).toEqual([])
    })
  })

  describe('what still stands at a welcome', () => {
    const back = async (wentAt: string) => {
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt })
      await pass(50)
    }
    const finished = (agent: ChiefAgent) => {
      reader.write(agent, 'person', 'Check the poster.', { state: 'working' })
      reader.write(agent, 'agent', 'The poster is ready.', { state: 'idle' })
    }
    it.each(['working', 'gone', 'another order'])('leaves out a finish that turned into %s before the welcome', async (change) => {
      const wentAt = new Date(Date.now() - 25 * 60_000).toISOString()
      const site = agents[0]!
      finished(site)
      await back(wentAt)
      if (change === 'another order') reader.write(site, 'person', 'Check the map instead.', { state: 'working' })
      else reader.change(site, { state: change === 'working' ? 'working' : 'gone' })
      await pass(5_000)
      expect(devices.clips).toEqual([])
    })
    it('keeps only the agent still finished when another resumes before the welcome', async () => {
      const wentAt = new Date(Date.now() - 25 * 60_000).toISOString()
      finished(agents[0]!)
      finished(agents[1]!)
      await back(wentAt)
      reader.change(agents[0]!, { state: 'working' })
      await pass(5_000)
      expect(last()).toBe('Welcome back. Docs is done. Docs says: The poster is ready.')
    })
    const gone = () => new Date(Date.now() - 25 * 60_000).toISOString()
    // Harness starts anew while they are there, and still knows that they had been away: "Welcome back. Docs is done." came a second time (2026-12-31).
    it.each([['what it had told as they came', false], ['what came of their order', true]])('says %s no second time as Harness starts anew', async (_, isThroughChief) => {
      const wentAt = gone(), [, docs] = agents
      if (isThroughChief) new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'tell Docs to check the poster', said: 'Sent to Docs!', sent: [{ agent: docs!.id, ok: true }] }), talk.shared()
      finished(docs!)
      await back(wentAt)
      const is = reader.presence()
      await pass(isThroughChief ? 5 * 60_000 : 20_000)
      expect(last()).toMatch(/Docs/)
      talk.line({ over: 'silence' })
      await talk.close(); await start()
      const from = devices.clips.length
      reader.goes(is)
      await pass(15 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text)).toEqual([])
      // Nor where they are taken to have come only now. What came of an order and got no word of theirs is told once more as they come, as ever.
      if (isThroughChief) return
      reader.goes({ ...is, since: new Date().toISOString() })
      await pass(15 * 60_000)
      expect(devices.clips.slice(from).map(({ text }) => text)).toEqual([])
    })
    it('but what they typed after an order of theirs that was told is news of its own', async () => {
      const [, docs] = agents
      new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'tell Docs to check the poster', said: 'Sent to Docs!', sent: [{ agent: docs!.id, ok: true }] }); talk.shared()
      finished(docs!); await pass(12 * 60_000); talk.line({ over: 'silence' }); await pass(12 * 60_000)
      const wentAt = new Date().toISOString(); await pass(1_000)
      reader.write(docs!, 'person', 'Check the map.', { state: 'working' }); reader.write(docs!, 'agent', 'The map is ready.', { state: 'idle' })
      await pass(25 * 60_000)
      const from = devices.clips.length
      await back(wentAt); await pass(20_000)
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/Docs is done/)
    })
    // "timer is done", told and heard, came again with "Welcome back" after the next talk (2026-12-31).
    it.each([['they spoke with Chief after it', true, 0], ['they gave no word at all', false, 1]])('what came of an order is told once more as they come only where they may have missed it: %s', async (_, speaks, times) => {
      const [, docs] = agents
      new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'tell Docs to check the poster', said: 'Sent to Docs!', sent: [{ agent: docs!.id, ok: true }] }); talk.shared()
      finished(docs!); await pass(12 * 60_000)
      expect(last()).toMatch(/Docs says: The poster is ready/)
      talk.line({ over: 'silence' }); await pass(60_000)
      if (speaks) { await say('What does Site do?'); talk.line({ over: 'silence' }) }
      const wentAt = new Date().toISOString()
      await pass(3 * 60 * 60_000)
      const from = devices.clips.length
      await back(wentAt); await pass(5 * 60_000)
      expect(devices.clips.slice(from).filter(({ text }) => /Docs/.test(text))).toHaveLength(times)
    })
    // An agent's name may be a word of the question too.
    it.each(['Phone prices', 'Docs folder'])('but what is done is told where Chief has spoken only of something else since: %s', async (topic) => {
      const wentAt = gone(), [site, docs] = agents
      finished(docs!); await pass(1_000)
      waits(topic, { agent: site!.id }); talk.changed(); await pass(60_000)
      expect(last()).not.toMatch(/Docs is done/)
      talk.line({ over: 'silence' }); await pass(9 * 60_000)
      const from = devices.clips.length
      await back(wentAt); await pass(20_000)
      expect(last()).not.toMatch(/Docs is done/)
      // The question comes first, and what is done behind it.
      const heard = async (): Promise<void> => { for (const { id } of devices.clips.slice(-2)) { talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }) } await pass(4_000) }
      for (const { id } of devices.clips) talk.line({ said: { id, ok: true } })
      await say('yes'); await heard(); await say('yes'); await heard()
      expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/Docs says: The poster is ready\.$/)
    })
    // With a question beside it a finish had been left out, and it never came again (2026-12-31).
    it('tells of what is done beside a question, which alone a yes is for, and once', async () => {
      const wentAt = gone(), [site, docs] = agents
      finished(docs!)
      const d = waits('Phone prices')
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe('Welcome back. Site has a question about phone prices. Want to hear it?')
      expect(await say('What did Docs say?')).toBe('Docs says: The poster is ready.')
      expect(await say('yes')).toBe(d.spoken)
      talk.line({ over: 'end' })
      const before = devices.clips.length
      await pass(3 * 60 * 60_000)
      expect(devices.clips.slice(before).filter(({ text }) => /Docs/.test(text))).toEqual([])
      expect(site!.id).toBe(d.agent)
    })
    // "Docs has answered. Want to hear?": they are told, and not asked (the owner, 2026-12-31).
    it.each([
      [['Docs'], 'Welcome back. Docs is done. Docs says: The poster is ready.'],
      [['Docs', 'Site'], /^Welcome back\. (?:Docs and Site|Site and Docs) are done\. (?:Docs|Site) says: The poster is ready\. (?:Docs|Site) says: The poster is ready\.$/],
      [['Docs', 'Site', 'Shop', 'Mail'], /^Welcome back\. Four tasks are done\. \S+ says: The poster is ready\.$/],
    ] as const)('what they said is told in the same breath: %j', async (names, words) => {
      const wentAt = gone()
      reader.add('Mail')
      for (const name of names) finished(reader.agents().find((one) => one.name === name)!)
      await back(wentAt); await pass(5_000)
      if (typeof words === 'string') expect(last()).toBe(words)
      else expect(last()).toMatch(words)
      expect(devices.clips).toHaveLength(1)
    })
    it('of money as well, with others about', async () => {
      const wentAt = gone(), docs = agents[1]!
      reader.write(docs, 'person', 'Check the invoice.', { state: 'working' })
      reader.write(docs, 'agent', 'The invoice is paid, 480 dollars.', { state: 'idle' })
      new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true }); talk.shared()
      await back(wentAt); await pass(5_000)
      expect(last()).toBe('Welcome back. Docs is done. Docs says: The invoice is paid, 480 dollars.')
    })
    it('of three that are done nothing is said before the question, and they are told once that is through', async () => {
      const wentAt = gone()
      reader.add('Mail')
      for (const agent of reader.agents().filter(({ name }) => name !== 'Site').slice(0, 3)) finished(agent)
      const d = waits('Phone prices')
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe('Welcome back. Site has a question about phone prices. Want to hear it?')
      const heard = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(4_000) }
      await heard()
      expect(await say('yes')).toBe(d.spoken)
      await heard(); await say('yes'); await heard()
      expect(last()).toMatch(/^\S+ says: The poster is ready\. And two more\.$/)
    })
    it('nothing more is asked with what is done alone, and a thank you gets silence', async () => {
      const wentAt = gone()
      finished(agents[1]!)
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe('Welcome back. Docs is done. Docs says: The poster is ready.')
      expect(await say('oh nice')).toBe('')
    })
    it.each([[2_900, 'Welcome back. Docs is done. Docs says: The poster is ready.'], [3_100, 'Welcome back. Docs has stopped. Docs says: The poster is ready.']])('is not held up by who tells whether it is done: after %s ms "%s"', async (ms, words) => {
      const wentAt = gone()
      judgesMs = ms
      finished(agents[1]!)
      await back(wentAt)
      await pass(1_900)
      expect(devices.clips).toEqual([])
      await pass(1_200)
      expect(last()).toBe(words)
      await pass(10_000)
      expect(devices.clips).toHaveLength(1)
    })
    // Asked first, Chief told of it, and a minute and a half later it was "Docs is done." all the same (2026-12-31).
    it.each([
      ['What did I miss?', 'The poster is ready, and so are the 24 prices.', undefined],
      ['What did I miss?', 'The 24 prices are in the list now.', 'Welcome back. Docs is done. Docs says: The poster is ready.'],
      ['How is Docs doing?', 'Docs has the poster ready.', 'Welcome back. Site is done. Site says: All 24 prices are in the list now.'],
      ['What did I miss?', 'It was a quiet morning.', 'Welcome back. Docs and Site are done. Site says: All 24 prices are in the list now. Docs says: The poster is ready.'],
    ])('nor tells again what they have just heard as they asked: "%s" "%s"', async (asks, answer, then) => {
      const wentAt = gone()
      reader.write(agents[0]!, 'person', 'Go on with the price list.', { state: 'working' })
      reader.write(agents[0]!, 'agent', 'All 24 prices are in the list now.', { state: 'idle' })
      finished(agents[1]!)
      await back(wentAt)
      mind = () => `<say>[calm] ${answer}</say>`
      expect(await say(asks)).toContain(answer)
      talk.line({ over: 'silence' })
      const before = devices.clips.length
      await pass(20 * 60_000)
      expect(devices.clips.slice(before).map(({ text }) => text.replace('Site and Docs', 'Docs and Site').replace(/^(?!Welcome back\. )/, 'Welcome back. '))).toEqual(then ? [then] : [])
    })
    // Its agent asked nothing, and "Site asks about" was not so (2026-12-31).
    it.each([['The clinic has the new times.', 'Welcome back. Site has news about clinic times. Want to hear it?'], ['The clinic has the new times. Which one suits you?', 'Welcome back. Site has a question about clinic times. Want to hear it?']])('who only told something has asked nothing: "%s"', async (wrote, words) => {
      const wentAt = gone(), message = reader.write(agents[0]!, 'agent', wrote).n
      waits('Clinic times', { agent: agents[0]!.id, message })
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe(words)
      expect(await say('yes')).toContain('The clinic times are ready.')
    })
    it('nor speaks over who speaks up meanwhile', async () => {
      const wentAt = gone()
      judgesMs = 2_800
      finished(agents[1]!)
      await back(wentAt)
      await pass(2_100)
      talk.line({ touch: 'talk' })
      await pass(2_000)
      expect(devices.clips).toEqual([])
    })
    it('who asks them something is not done', async () => {
      const wentAt = gone()
      finished(agents[0]!)
      await pass(60_000)
      waits('Phone prices')
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe('Welcome back. Site has a question about phone prices. Want to hear it?')
    })
    it('what stopped on an error is not done', async () => {
      const wentAt = gone(), docs = agents[1]!
      reader.write(docs, 'person', 'Check the poster.', { state: 'working' })
      reader.write(docs, 'harness', 'API Error: 500', { state: 'failed' })
      await back(wentAt)
      await pass(5_000)
      expect(last()).toBe('Welcome back. Docs stopped because of an error.')
    })
    it('nor is it news once they have been back a while', async () => {
      const wentAt = gone()
      finished(agents[1]!)
      talk.line({ pro: true, quiet: true })
      await back(wentAt)
      await pass(20 * 60_000)
      talk.line({ pro: true, quiet: false })
      await pass(5 * 60_000)
      expect(devices.clips).toEqual([])
    })
    it.each(['end', 'restart'])('a hum at the welcome counts as heard, even after %s', async (how) => {
      const d = waits('Phone prices')
      await back(new Date(Date.now() - 25 * 60_000).toISOString())
      await pass(6_000)
      expect(last()).toBe('Welcome back. Site has a question about phone prices. Want to hear it?')
      talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
      talk.line({ heard: { id: 'ack', text: 'Mhm.', ms: 400 } })
      await pass(50)
      talk.line({ over: 'end' })
      if (how === 'restart') { await talk.close(); await start() }
      const before = devices.clips.length
      const away = new Date().toISOString()
      reader.goes({ there: false, since: away, lastWord: away })
      await pass(15 * 60_000)
      await back(away)
      await pass(5_000)
      expect(devices.clips).toHaveLength(before)
      await pass(2 * 60 * 60_000)
      expect(devices.clips).toHaveLength(before)
      expect(decisions.open().map(({ id }) => id)).toEqual([d.id])
      expect(devices.sends).toEqual([])
    })
    it('a changed question can be raised after the old one was heard', async () => {
      const d = waits('Phone prices')
      await back(new Date(Date.now() - 25 * 60_000).toISOString())
      await pass(5_000)
      await say('Mhm.')
      talk.line({ over: 'end' })
      await pass(15 * 60_000)
      decisions.better(d.id, { topic: 'Tablet prices', spoken: 'Are the tablet prices ready?' })
      await back(new Date(Date.now() - 15 * 60_000).toISOString())
      await pass(5_000)
      expect(last()).toMatch(/tablet prices/i)
    })
    it('hearing a question does not cancel a promised reminder', async () => {
      const d = waits('Phone prices')
      await back(new Date(Date.now() - 25 * 60_000).toISOString())
      await pass(5_000)
      await say('Mhm.')
      const until = new Date(Date.now() + 15 * 60_000).toISOString()
      decisions.close(d.id, 'later', { until })
      talk.line({ over: 'end' })
      await pass(15 * 60_000 + 100)
      expect(last()).toBe(d.spoken)
      expect(devices.clips).toHaveLength(3)
    })
    it('a deadline still brings a question that was heard', async () => {
      const due = new Date(Date.now() + 30 * 60_000).toISOString()
      const d = waits('Phone prices', { due })
      await back(new Date(Date.now() - 25 * 60_000).toISOString())
      await pass(5_000)
      await say('Mhm.')
      talk.line({ over: 'end' })
      const before = devices.clips.length
      await pass(15 * 60_000)
      expect(devices.clips).toHaveLength(before + 1)
      expect(devices.clips.at(-1)?.about).toBe(d.id)
    })
  })

  it('as they come back to something new, once', async () => {
    talk.line({ locked: true })
    const phone = waits('Phone prices')
    await pass(20 * 60_000)
    expect(devices.clips).toEqual([])
    talk.line({ locked: false })
    await pass(300)
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    await pass(5_000)
    expect(devices.clips.map((clip) => clip.text)).toEqual(['Welcome back. Site has a question about phone prices. Want to hear it?'])
    expect(await say('sure')).toBe(phone.spoken)
  })

  it.each([
    'Hi.', 'hey', 'Hello?', 'yo', 'Morning!', 'good morning', 'yeah?', 'Yes?', 'what', "what's up", 'go', 'go on', 'shoot', 'tell me', "I'm here", "I'm back", 'sure', 'huh?', 'Mhm.', 'what is it', 'Chief', 'hey Chief', 'okay what', 'dạ', 'ừ', 'gì', 'gì vậy', 'nói đi', 'alo', 'chào em',
  ])('to "got a minute?" the one question is whether it may: "%s" is a yes, and the decision comes at once', async (words) => {
    const phone = waits('Phone prices')
    await pass(20_100)
    expect(await say(words)).toBe(phone.spoken)
    expect(asked).toEqual([])
  })

  it('asks for the words again when the recognizer gave too many, and never takes a yes to that as an answer', async () => {
    const d = waits('Phone prices')
    await pass(20_100)
    expect(await say('Yes, go ahead.')).toBe(d.spoken)
    talk.line({ heard: { id: 'dropped', text: '', tooMany: true } })
    await pass(50)
    expect(last()).toBe('Could you say the whole message again?')
    expect(devices.clips.at(-1)?.answers).toBe('dropped')
    await say('Okay.')
    expect(devices.sends).toEqual([])
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
  })

  it('keeps quiet on a dropped recording where somebody else was heard lately, and on an ordinary silence', async () => {
    waits('Phone prices')
    await pass(20_100)
    const before = devices.clips.length
    talk.line({ heard: { id: 'silence', text: '' } })
    await pass(50)
    mind = () => '<say></say>'
    await say('Over there. By the plants. That is')
    talk.line({ heard: { id: 'room', text: '', tooMany: true } })
    await pass(50)
    expect(devices.clips).toHaveLength(before)
    expect(devices.sends).toEqual([])
  })

  it('and what is for the room is no answer to it: the office talks, and a button speaks on that desk', async () => {
    const phone = waits('Phone prices')
    await pass(20_100)
    const pieces = devices.pieces.length
    // Where code cannot tell, the model does, and no "one moment" is said before it has.
    mind = () => '<say></say>'
    for (const words of ['Over there. By the plants. That is', "Light rain today, and eighteen degrees.", 'the blue ones are over there, Peter']) {
      const missed = devices.missed
      expect(await say(words), words).toBe('')
      expect(devices.missed, words).toBe(missed + 1)
    }
    await pass(5_000)
    expect(devices.pieces).toHaveLength(pieces)
    // It is still what they are asked.
    expect(await say('Chief?')).toBe(phone.spoken)
  })

  it('and an order of their own is done first, or a question of theirs answered, by itself: the decision comes as they take note of it', async () => {
    const phone = waits('Phone prices')
    await pass(20_100)
    expect(await say('tell Docs to wait until tomorrow')).toMatch(WENT)
    expect(devices.sends).toHaveLength(1)
    expect(await say('Okay.')).toContain(phone.spoken)
    expect(await say('yes')).toMatch(WENT)
    expect(devices.sends).toHaveLength(2)
    talk.line({ over: 'silence' })
    // The model's answer too; and where Chief has to ask something first, it is what it came for all the same.
    await pass(15 * 60_000)
    const button = waits('Button edges')
    await pass(20_100)
    mind = () => '<say>[happy] The page is live since ten.</say>'
    // Not on the end of an answer: they may go on with it. It comes as they take note of it.
    expect(await say('how is the page of Site')).toBe('The page is live since ten.')
    expect(await say('Okay.')).toContain(button.spoken)
    talk.line({ over: 'silence' })
    await pass(15 * 60_000)
    const shop = waits('Shop colours')
    await pass(20_100)
    expect(await say('tell Mail to scrap the whole project')).toMatch(/Mail.*\?$/)
    expect(await say('yes')).toMatch(/Mail[^?]*$/)
    expect(await say('Thanks.')).toContain(shop.spoken)
  })

  it('and "not now" before something of their own puts off what it came for: that alone is answered, and Chief waits for their next break', async () => {
    for (const words of ['not now, how is the page of Site', 'No. How is the page of Site?', 'later, how is the page of Site']) {
      waits('Phone prices')
      await pass(20_100)
      mind = () => '<say>[happy] The page is live since ten.</say>'
      expect(await say(words), words).toBe('The page is live since ten.')
      talk.line({ over: 'silence' })
      const clips = devices.clips.length
      for (let i = 0; i < 20 * 12; i++) { reader.works(5); await pass(5_000) }
      expect(devices.clips, words).toHaveLength(clips)
      await pass(15 * 60_000)
      expect(devices.clips.length, words).toBeGreaterThan(clips)
      for (const d of decisions.open()) decisions.close(d.id, 'moved_on')
      await pass(4 * 60 * 60_000)
    }
  })

  // The model took six seconds for either, with the page beside it (2026-12-30).
  it('and how one project stands, or whether anything is broken, is said by code there too', async () => {
    mind = () => '<say>[calm] The model said it.</say>'
    for (const [words, answer] of [["not now, how's the shop?", 'The new menu page is live, and photos come next.'], ['wait, how is the shop doing?', 'The new menu page is live, and photos come next.'], ['later. Is anything broken?', 'Billing: card payments fail on phones, and nobody knows why.'], ['is anything broken?', 'Billing: card payments fail on phones, and nobody knows why.']] as const) {
      const at = stamp(Date.now())
      notes.writePage(`## Billing\n> Card payments fail on phones, and nobody knows why. (${at})\n- Stuck: card payments fail on phones (${at})\n\n## Shop\n> The new menu page is live, and photos come next. (${at})\n- The menu page is live (${at})\n`)
      const d = waits('Phone prices')
      notes.writePage(notes.page(), takenIn(reader, notes.page()))
      await pass(20_100)
      expect((await say(words)).slice(0, answer.length), words).toBe(answer)
      talk.line({ over: 'silence' })
      decisions.close(d.id, 'moved_on')
      await pass(4 * 60 * 60_000)
    }
  })

  it('and what they asked for is not cut for its sake: it comes once they have heard that', async () => {
    const at = stamp(Date.now())
    notes.writePage(`## Billing\n> Card payments fail on phones, and nobody knows why. (${at})\n- Stuck: card payments fail on phones (${at})\n\n## Shop\n> The new menu page is live, and photos come next. (${at})\n- The menu page is live (${at})\n\n## Garden\n> The plant list is in order again. (${at})\n- The list is in order (${at})\n`)
    const phone = waits('Phone prices', { spoken: 'Both sellers have sent their prices, and want to know by noon. Take the lower one?' })
    notes.writePage(notes.page(), takenIn(reader, notes.page()))
    await pass(20_100)
    expect(await say('how is everything going')).toBe('One thing waits for you. Billing: card payments fail on phones, and nobody knows why. Shop: the new menu page is live. Garden: the plant list is in order again.')
    expect(await say('okay')).toBe(`Site asks: ${phone.spoken}`)
  })

  it('not anew with each one that comes, where nobody took up the last: at a better moment with all of them', async () => {
    const began = (): string[] => devices.clips.filter((clip) => !clip.answers).map((clip) => clip.text)
    waits('Phone prices'); talk.changed()
    await pass(21_000)
    expect(began()).toHaveLength(1)
    await pass(8_000); talk.line({ over: 'silence' })
    for (const topic of ['Button edges', 'Shop colours', 'Launch mails']) { await pass(90_000); waits(topic); talk.changed() }
    await pass(3 * 60_000)
    expect(began()).toHaveLength(1)
    await pass(20 * 60_000)
    expect(began()).toHaveLength(2)
    expect(began()[1]).toMatch(/four things/i)
  })

  it('and as it comes where they took up the last', async () => {
    const began = (): string[] => devices.clips.filter((clip) => !clip.answers).map((clip) => clip.text)
    waits('Phone prices'); talk.changed()
    await pass(21_000)
    await say('yes'); await say('yes'); await pass(3_000); talk.line({ over: 'silence' })
    await pass(90_000); waits('Button edges'); talk.changed(); await pass(21_000)
    expect(began()).toHaveLength(2)
  })

  it('never into a talk, nor with the computer locked', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ locked: true })
    waits('Phone prices')
    await pass(60_000)
    talk.line({ over: 'silence' })
    await pass(5 * 60_000)
    expect(devices.clips).toEqual([])
    talk.line({ locked: false })
    await pass(2_100)
    expect(last()).toContain('phone prices')
  })
})

describe('Chief reports back', () => {
  /** An order through Chief, by voice; then its agent does it, and says [text]. */
  const orders = async (name: string, what: string): Promise<ChiefAgent> => {
    const agent = agents.find((one) => one.name === name)!
    talk.line({ touch: 'talk' })
    await say(`tell ${name} to ${what}`)
    expect(devices.sends.at(-1)).toMatchObject({ agentId: agent.id })
    reader.write(agent, 'person', devices.sends.at(-1)!.text, { state: 'working' })
    talk.line({ over: 'silence' })
    asked.length = 0
    return agent
  }
  const ends = (agent: ChiefAgent, text: string): void => { reader.write(agent, 'agent', text, { state: 'idle' }) }

  it('once an order of theirs is done, by itself and in one sentence, and then listens', async () => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    const before = devices.clips.length
    ends(site, 'The launch photo is on the first page now.')
    await pass(4_000)
    expect(devices.clips).toHaveLength(before)
    await pass(4_000)
    expect(last()).toBe('Site says: The launch photo is on the first page now.')
    expect(devices.clips.at(-1)).not.toHaveProperty('ends')
    // They heard it, and want nothing: nothing is said to that, and it does not come again.
    expect(await say('oh nice')).toBe('')
    talk.line({ over: 'silence' })
    const at = new Date().toISOString()
    await pass(60 * 60_000)
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    await pass(60_000)
    expect(devices.clips).toHaveLength(before + 1)
    expect(asked).toEqual([])
  })

  it('and a hum says that they heard it', async () => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    ends(site, 'The launch photo is on the first page now.')
    await pass(27_000)
    const told = devices.clips.length
    expect(await say('mhm')).toBe('')
    talk.line({ over: 'silence' })
    await pass(30 * 60_000)
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    await pass(60_000)
    expect(devices.clips).toHaveLength(told)
  })

  it('by itself, and a decision that opened meanwhile after it', async () => {
    const docs = await orders('Docs', 'use the photo from the launch')
    await pass(5 * 60_000)
    ends(docs, 'The launch photo is on the first page now.')
    const prices = waits('Phone prices')
    await pass(8_000)
    expect(last()).toBe('Docs says: The launch photo is on the first page now.')
    talk.line({ over: 'silence' })
    await pass(4 * 60_000)
    expect(last()).toMatch(/phone prices.* Got a minute\?$/i)
    expect(await say('sure')).toBe(prices.spoken)
  })

  it('once more as they come back when nobody was there to hear it, then never, and not twice after a restart', async () => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    ends(site, 'The launch photo is on the first page now.')
    await pass(30_000)
    talk.line({ over: 'silence' })
    const heard = devices.clips.length, back = async (): Promise<void> => {
      await pass(30 * 60_000)
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
      await pass(5_000)
      talk.line({ over: 'silence' })
    }
    await talk.close()
    await start()
    await pass(20 * 60_000)
    expect(devices.clips).toHaveLength(heard)
    await back()
    expect(devices.clips.slice(heard).map((clip) => clip.text)).toEqual(['Welcome back. Site says: The launch photo is on the first page now.'])
    await back()
    expect(devices.clips).toHaveLength(heard + 1)
  })

  it('what they typed themselves is an answer as they come back, and its agent\'s own words are said to who asks', async () => {
    const back = async (): Promise<void> => {
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
      await pass(5_000)
    }
    const [site, docs] = [reader.add('Site'), reader.add('Docs')]
    reader.write(site, 'person', 'Use the photo from the launch.', { state: 'working' })
    await pass(60_000)
    ends(site, 'I did not touch the launch photo.')
    await pass(20 * 60_000)
    await back()
    expect(last()).toBe('Welcome back. Site has stopped. Site says: I did not touch the launch photo.')
    expect(judged).toEqual([{ asked: 'Use the photo from the launch.', said: 'I did not touch the launch photo.' }])
    expect(await say('What did it say?')).toBe('Site says: I did not touch the launch photo.')
    talk.line({ over: 'silence' })
    // Nothing in it that can be said aloud: then what it is about.
    reader.write(docs, 'person', 'Fix the title of the first page.', { state: 'working' })
    await pass(60_000)
    ends(docs, 'See `src/hero.ts`.')
    await pass(20 * 60_000)
    await back()
    expect(await say('tell me more')).toMatch(/^Docs is done with this: Fix the title of the first page\./)
  })

  it.each([['before', 'There you are. Site is done. Site says: The prices are settled.'], ['after', undefined]] as const)('and where they went %s it was done, with its question settled by its agent', async (when, said) => {
    const [d] = await there('Phone prices'), site = reader.agent(d!.agent)!
    talk.line({ over: 'silence' })
    reader.write(site, 'person', 'Fix the prices.', { state: 'working' })
    const before = new Date().toISOString()
    await pass(1_000)
    ends(site, 'The prices are settled. I merged them already.')
    decisions.close(d!.id, 'moved_on')
    await pass(1_000)
    const wentAt = when === 'before' ? before : new Date().toISOString()
    await pass(35 * 60_000)
    const at = new Date().toISOString(), clips = devices.clips.length
    reader.goes({ there: true, since: at, lastWord: at, wentAt })
    await pass(5_000)
    expect(devices.clips.slice(clips).map((clip) => clip.text)).toEqual(said ? [said] : [])
  })

  it('as they come back and talk with Chief at once, what was answered meanwhile comes after, by whose it is, with no welcome', async () => {
    const [site, docs] = agents
    reader.write(docs, 'person', 'Fix the title of the first page.', { state: 'working' })
    reader.write(site, 'person', 'Use the photo from the launch.', { state: 'working' })
    await pass(60_000)
    ends(docs, 'The title reads Winter glaze now.')
    await pass(1_000)
    ends(site, 'I did not touch the launch photo.')
    await pass(20 * 60_000)
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    mind = () => '<say>Nothing before lunch.</say>'
    talk.line({ touch: 'talk' })
    expect(await say('what do you still need from me before lunch?')).toBe('Nothing before lunch.')
    talk.line({ over: 'silence' })
    const heard = devices.clips.length
    await pass(3 * 60_000)
    expect(devices.clips.slice(heard).map((clip) => clip.text)).toEqual(['Docs is done. Site has stopped. Site says: I did not touch the launch photo. Docs says: The title reads Winter glaze now.'])
  })

  it('and "tell it to publish it" is then for the agent it told of', async () => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    ends(site, 'The launch photo is on the first page now.')
    await pass(27_000)
    mind = () => '<say></say>'
    await say('good, tell it to publish it')
    const about = asked.find((one) => one.includes('They said: "good, tell it to publish it"'))
    expect(about).toContain('Site')
    expect(about).toContain('The launch photo is on the first page now.')
    expect(site.id).toBe(agents[0].id)
  })

  it.each(['okay', 'great', 'cool, good job', 'tốt lắm'])('and is not answered back: "%s" says that they heard it', async (words) => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    ends(site, 'The launch photo is on the first page now.')
    await pass(27_000)
    expect(last()).toMatch(/^Site says: /)
    expect(await say(words)).toBe('')
    expect(asked).toEqual([])
  })

  it.each([[1, 'before its sentence is there'], [10, 'after it']])('and not once more of what they have just heard as they asked for it, %i s after it ended: %s', async (seconds) => {
    const site = await orders('Site', 'use the photo from the launch')
    await pass(5 * 60_000)
    talk.line({ touch: 'talk' })
    ends(site, 'The launch photo is on the first page now.')
    await pass(seconds * 1_000)
    mind = () => '<say>[calm] Site is done, the launch photo is on the first page.</say>'
    expect(await say('how is Site doing')).toContain('Site is done')
    const heard = devices.clips.length
    talk.line({ over: 'silence' })
    await pass(20 * 60_000)
    expect(devices.clips).toHaveLength(heard)
    // Also not by a Chief that has started again since.
    await talk.close()
    await start()
    await pass(20 * 60_000)
    expect(devices.clips).toHaveLength(heard)
  })

  it.each([['by itself', 'silence'], ['with a tap', 'tap']])('at once also where the talk with that order ended just now %s', async (_, over) => {
    const agent = await orders('Site', 'use the photo from the launch')
    if (over === 'tap') { talk.line({ touch: 'talk' }); await pass(1_000); talk.line({ over: 'tap' }) }
    const before = devices.clips.length
    ends(agent, 'The launch photo is on the first page now.')
    await pass(8_000)
    expect(devices.clips.slice(before).map((clip) => clip.text)).toEqual(['Site says: The launch photo is on the first page now.'])
  })

  it('of several the newest in words and the rest as a number', async () => {
    const site = await orders('Site', 'use the photo from the launch'), docs = await orders('Docs', 'fix the title')
    reader.goes({ there: false, since: new Date().toISOString(), lastWord: new Date(Date.now() - 2 * 60 * 60_000).toISOString() })
    ends(site, 'The launch photo is on the first page now.')
    await pass(60_000)
    ends(docs, 'The title reads Winter glaze now.')
    await pass(60_000)
    const before = devices.clips.length, at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    await pass(10_000)
    expect(devices.clips.slice(before).map((clip) => clip.text)).toEqual(['Welcome back. Docs says: The title reads Winter glaze now. And one more.'])
    // That one is said as they ask, in the talk that Chief began with it too.
    const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(1_000)
    expect(await say('What else?')).toBe('Site says: The launch photo is on the first page now.')
  })

  it.each([['before it was told, once', false, 1], ['since it was told to an empty room, no more', true, 0]] as const)('of an agent that was closed %s', async (_, isTold, times) => {
    const site = await orders('Site', 'use the photo from the launch'), away = (): void => reader.goes({ there: false, since: new Date().toISOString(), lastWord: new Date(Date.now() - 2 * 60 * 60_000).toISOString() })
    if (!isTold) away()
    ends(site, 'The launch photo is on the first page now.')
    await pass(30_000)
    if (isTold) { expect(last()).toMatch(/^Site says: /); talk.line({ over: 'silence' }); away() }
    reader.change(site, { state: 'stopped' })
    await pass(30 * 60_000)
    const before = devices.clips.length, at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - 25 * 60_000).toISOString() })
    await pass(10_000)
    expect(devices.clips.slice(before).filter(({ text }) => text.includes('Site says: The launch photo'))).toHaveLength(times)
  })

  it('while they talk at its next pause, once, and nothing of what they typed themselves', async () => {
    const site = await orders('Site', 'use the photo from the launch')
    reader.write(agents[1], 'person', 'clean the list', { state: 'working' })
    await pass(5 * 60_000)
    talk.line({ touch: 'talk' })
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    const before = devices.clips.length
    ends(site, 'The launch photo is on the first page now.')
    ends(agents[1], 'The list is clean.')
    await pass(8_000)
    expect(devices.clips).toHaveLength(before + 1)
    talk.line({ over: 'silence' })
    await pass(3 * 60_000)
    expect(devices.clips.slice(before).map((clip) => clip.text)).toEqual(['Site says: The launch photo is on the first page now.'])
  })
})

describe('what waits', () => {
  it('is told by topic, and those they pick come one after the other', async () => {
    const all = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    expect(await say("what's waiting?")).toBe('Four. Phone prices, button edges and shop colours matter most. Which ones?')
    expect(await say('just the mails and the button')).toBe(all[3].spoken)
    expect(await say('yes')).toMatch(/^(?:\[\w+\] )?Should I ask \S+ to launch mails\?$/)
    expect(await say('yes')).toContain(all[1].spoken)
    expect(await say('no')).toMatch(/^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/)
    expect(decisions.open().map((d) => d.topic)).toEqual(['Phone prices', 'Shop colours'])
    // One that is skipped stays in the list.
    expect(await say('the phone prices')).toBe(all[0].spoken)
    expect(await say('skip that one')).toMatch(/^It stays on your list\./)
    expect(decisions.open()).toHaveLength(2)
    expect(asked).toEqual([])
  })

  // "What else?", and the one that was left was answered in that moment: Chief had nothing to say, and said nothing (2026-12-30).
  describe('and what else waits is gone as it is to be brought', () => {
    /** What happens in the moment that one is looked at. */
    let gone: Set<string>, meanwhile: (id: string) => void
    const has = async (...topics: string[]): Promise<Decision[]> => {
      gone = new Set()
      meanwhile = () => {}
      still = async (id) => { meanwhile(id); if (!gone.has(id)) return true; if (decisions.open().some((d) => d.id === id)) decisions.close(id, 'moved_on'); return false }
      return there(...topics)
    }
    const puts = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await pass(50) }
    it.each([['What else?', "That's all for now."], ['Anything else?', "That's all for now."], ['Còn gì nữa không?', 'Tạm thời hết rồi.']])('"%s": %s', async (words, said) => {
      await has()
      talk.line({ touch: 'talk' }); await pass(50)
      gone.add(waits('Menu layout').id)
      expect(await say(words)).toBe(said)
      expect(asked).toEqual([])
    })
    it('where Chief had spoken of that one, it says that it is closed', async () => {
      const [menu, image] = await has('Menu layout', 'Garden image')
      await puts(image!); await puts(menu!)
      await say('yes')
      gone.add(image!.id)
      expect(await say('What else?')).toBe("The other question is closed. That's all for now.")
    })
    it('and one that came in that moment is brought', async () => {
      const [menu] = await has('Menu layout')
      await puts(menu!)
      const image = waits('Garden image')
      gone.add(image.id)
      let name: Decision | undefined
      meanwhile = (id) => { if (id === image.id) name ??= waits('Shop name') }
      expect(await say('What else?')).toBe(name!.spoken)
    })
    it('and of two that came, the first gone too, the second is', async () => {
      const [menu] = await has('Menu layout')
      await puts(menu!)
      const image = waits('Garden image')
      gone.add(image.id)
      let came: Decision[] | undefined
      meanwhile = (id) => { if (id === image.id && !came) { came = [waits('Shop name'), waits('Price list')]; gone.add(came[0]!.id) } }
      expect(await say('What else?')).toBe(`Mail asks: ${came![1]!.spoken}`)
    })
    it('and so is what was before them: it is not said to wait', async () => {
      const [menu] = await has('Menu layout')
      await puts(menu!)
      const image = waits('Garden image')
      gone.add(image.id)
      meanwhile = (id) => { if (id === image.id) decisions.close(menu!.id, 'moved_on') }
      expect(await say('What else?')).toBe("That's all for now.")
    })
    it('and what they were asked before stays before them', async () => {
      const [menu] = await has('Menu layout')
      await puts(menu!)
      gone.add(waits('Garden image').id)
      expect(await say('What else?')).toBe('Nothing else. Only this one: shall we take them?')
      await say('yes')
      expect(decisions.get(menu!.id)!.how).toBe('said')
    })
  })

  it('and what else waits is told by topic, or brought when it is one', async () => {
    const all = await there('Opening speech', 'Menu layout', 'Garden image', 'Button edge')
    talk.line({ touch: 'next', decision: all[3].id })
    await pass(50)
    expect(await say('what else is waiting')).toBe('Three more: the opening speech, the menu layout and the garden image.')
    expect(await say('the garden image')).toBe(`Shop asks: ${all[2].spoken}`)
    await say('yes')
    decisions.close(all[0].id, 'moved_on')
    talk.line({ touch: 'next', decision: all[3].id })
    await pass(50)
    expect(await say('and the other one?')).toBe(`Docs asks: ${all[1].spoken}`)
    expect(asked).toEqual([])
  })

  it('and what Chief would do is its pick and why, as they were written, and "do that" sends it', async () => {
    const password = waits('Button password', { options: ['Add it tonight', 'Wait for them'], pick: 0, why: 'Only you have the password', yes: undefined, no: undefined })
    talk.line({ touch: 'next', decision: password.id })
    await pass(50)
    expect(await say('what do you think?')).toBe("I'd add it tonight. Only you have the password.")
    expect(await say('okay do that')).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Add it tonight\n/)
    expect(asked).toEqual([])
  })

  it('as people say it: what is going on, let us skip this, and what did you say', async () => {
    // Two minutes after an opening that nobody answered, and it is settled by then.
    const first = waits('Phone prices')
    await pass(20_100)
    talk.line({ over: 'silence' })
    decisions.close(first.id, 'moved_on')
    await pass(2 * 60_000)
    const [button, shop] = [waits('Button edges'), waits('Shop colours')]
    talk.line({ touch: 'talk' })
    mind = () => '<say>[cheerful] The page went live this morning.</say>'
    expect(await say("What's going on?")).toMatch(/^Two wait for you: (?:the )?button edges and (?:the )?shop colours\. The page went live this morning\.$/)
    talk.line({ touch: 'next', decision: button.id })
    await pass(50)
    mind = () => '<say>[calm] The arms can wait; I would rather see the colours first.</say>'
    const models = asked.length
    expect(await say("Hm, hard to say. Skip that one for now.")).toBe('It stays on your list.')
    expect(decisions.open().map((d) => d.id)).toEqual([button.id, shop.id])
    // Again is what was said last, word for word, however they ask for it.
    const before = last()
    for (const words of ['Come again? What was that?', "Sorry, I didn't catch that.", 'say it again', 'nói gì vậy']) expect(await say(words), words).toBe(before)
    expect(asked).toHaveLength(models)
    expect(devices.sends).toEqual([])
  })

  it('a yes to an opening whose decision is settled by then gets what waits, or that nothing does', async () => {
    const first = waits('Phone prices')
    await pass(20_100)
    decisions.close(first.id, 'moved_on')
    const button = waits('Button edges')
    expect(await say('what is it')).toBe(button.spoken)
  })

  it('and why is told by code, from what was written as it was opened, and the question again', async () => {
    const key = waits('Button key', { options: ["I'll add the key tonight", 'Leave the button for now'], pick: 0, spoken: 'The second button needs its key. Add it tonight?', because: 'Only you have its password', why: 'It takes two minutes', facts: ['The button is on your desk.'], yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: key.id })
    await pass(50)
    expect(await say('why?')).toBe('Only you have its password. Add it tonight?')
    expect(await say('what would you do')).toBe("I'd add the key tonight. It takes two minutes.")
    expect(asked).toEqual([])
    // That reason they have heard: what is behind it the model finds in what is known. It had been said again, word for word, and a fact of any
    // kind after it, a commit's number too (their own decisions, 2026-12-30).
    mind = () => '<say>[calm] The button lies on your desk, next to the lamp.</say>'
    expect(await say('why')).toBe('The button lies on your desk, next to the lamp.')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(`They ask why you would do that. They have heard: "I'd add the key tonight. It takes two minutes."`)
    // "Do that" is still to what Chief would do.
    expect(await say('okay do that')).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^I'll add the key tonight\n/)
  })

  it('"tell me more" is about what is before them: what it is, by code, and then what is known and was not said', async () => {
    const beta = waits('Beta', { spoken: 'The beta is ready. Open it tonight?', about: 'It is the first version of your site that others can use.', facts: ['Prices in euros were not tested.', 'It can be closed again within a minute.'] })
    talk.line({ touch: 'next', decision: beta.id })
    await pass(50)
    // The tap said the question alone: what stood before it comes first (chief-brain.md, open 2).
    expect(await say('tell me more')).toBe('The beta is ready. Open it tonight?')
    expect(await say('tell me more')).toBe('It is the first version of your site that others can use.')
    expect(asked).toEqual([])
    mind = () => '<say>[calm] Prices in euros were not tested. It can be closed again within a minute.</say>'
    expect(await say('more details please')).toBe('Prices in euros were not tested. It can be closed again within a minute.')
    expect(asked[0]).toContain(`They want to know more of ${beta.id} before they choose.`)
    expect(await say('yes')).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Yes, do it\n/)
  })

  it.each(["I don't know, what do you think", 'hmm, not sure, what would you do', 'no idea, what do you recommend?', 'không biết nữa, em nghĩ sao'])('"%s" gets its view at once', async (words) => {
    const key = waits('Button key', { options: words.startsWith('không') ? ['Thêm khoá tối nay', 'Để sau'] : ['Add the key tonight', 'Leave it for now'], why: words.startsWith('không') ? 'Chỉ mất hai phút' : 'It takes two minutes', pick: 0 })
    talk.line({ touch: 'next', decision: key.id })
    await pass(50)
    expect(await say(words)).toBe(words.startsWith('không') ? 'Nên thêm khoá tối nay. Chỉ mất hai phút.' : "I'd add the key tonight. It takes two minutes.")
    expect(asked).toEqual([])
  })

  it('an option in its own words is that one, after a view and a why too', async () => {
    const disk = waits('Disk space', { options: ['Yes, one shared build folder on the external disk', 'No, keep separate builds and clean up every couple of days'], pick: 0, spoken: "Disk's cleaned; it refills in two days. Share one build folder?", why: 'It stops the disk filling every two days.' })
    talk.line({ touch: 'next', decision: disk.id })
    await pass(50)
    await say('what do you think')
    mind = () => '<say>[calm] The builds filled a hundred gigabytes in under two days.</say>'
    await say('hmm why')
    expect(await say('no, keep separate builds')).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^No, keep separate builds and clean up every couple of days\n/)
  })

  it('and the rest is put off until tomorrow, once they said yes to how many', async () => {
    const all = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    await say('the phone prices')
    expect(await say('the rest tomorrow')).toBe('Ask you about the other three tomorrow at 9?')
    expect(decisions.open()).toHaveLength(4)
    expect(await say('yes')).toBe('I will ask you tomorrow at 9.')
    expect(decisions.open().map((d) => d.id)).toEqual([all[0].id])
    expect(new Date(decisions.get(all[1].id)!.until!).getHours()).toBe(9)
    // What they were asked before is still what a yes is to.
    talk.line({ touch: 'next', decision: all[0].id })
    await pass(50)
    expect(await say('yes')).toMatch(WENT)
  })
})

describe('which of what waits', () => {
  const HAS = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/
  const open = (): Array<string | undefined> => decisions.open().map((d) => d.topic)
  beforeEach(() => { talk.line({ touch: 'talk' }) })

  it('goes on by itself with what they picked, and with nothing else', async () => {
    const [phone, button] = await there('Phone prices', 'Button edges')
    talk.line({ touch: 'talk' })
    expect(await say("what's waiting?")).toBe('Two: phone prices and button edges. Which one first?')
    expect(await say('the button')).toBe(button.spoken)
    expect(await say('yes')).toMatch(HAS)
    await say("what's waiting?")
    expect(last()).toBe(phone.spoken)
  })

  it('is the others where they say which not', async () => {
    const [phone, , shop] = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    expect(await say('not the button')).toBe(phone.spoken)
    expect(await say('yes')).toContain(shop.spoken)
    // And once they come by themselves, one that is not wanted does not.
    await there('Start pages')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    await say('all of them')
    expect(await say('not the mails')).toBe('Noted.')
    expect(open()).toContain('Launch mails')
  })

  it('is now for some and tomorrow for the rest, in one breath', async () => {
    const [phone] = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    expect(await say('the phone now and the rest tomorrow')).toBe('Ask you about the other three tomorrow at 9?')
    expect(open()).toHaveLength(4)
    expect(await say('yes, but not the mails')).toBe(`I will ask you tomorrow at 9. Site asks: ${phone.spoken}`)
    expect(open()).toEqual(['Phone prices', 'Launch mails'])
    expect(await say('yes')).toMatch(HAS)
  })

  it('is put off to another time than Chief said, or not at all', async () => {
    const [, button] = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    await say('the phone')
    await say('the rest tomorrow')
    expect(await say('no, on Friday')).toBe('I will ask you on Friday at 9.')
    expect(new Date(decisions.get(button.id)!.until!).getDay()).toBe(5)
    await there('Start pages', 'Backup plans', 'Old files', 'Test runs')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    await say('the rest tomorrow')
    expect(await say('no')).toBe('Noted.')
    expect(open()).toHaveLength(5)
  })

  it('is put off at once where each is named, and said back by name', async () => {
    const [, button] = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    expect(await say('the button tomorrow at ten')).toBe('I will ask you about button edges tomorrow at 10.')
    expect(new Date(decisions.get(button.id)!.until!).getHours()).toBe(10)
    expect(open()).toEqual(['Phone prices', 'Shop colours', 'Launch mails'])
    expect(asked).toEqual([])
  })

  it('is asked where their words fit two', async () => {
    const all = await there('Button edges', 'Button voices', 'Phone prices')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    expect(await say('the button')).toBe('Button edges, or button voices?')
    expect(await say('the second one')).toBe(all[1].spoken)
  })

  it('is one they bring up in the middle, and then what they had picked', async () => {
    const [phone, button, shop] = await there('Phone prices', 'Button edges', 'Shop colours', 'Launch mails')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    expect(await say('the phone and the button')).toBe(phone.spoken)
    expect(await say("let's do the shop colours first")).toBe(shop.spoken)
    expect(await say('yes')).toContain(button.spoken)
  })

  it('is none of it until tomorrow, when that is their answer to "got a minute?"', async () => {
    talk.line({ over: 'end' })
    await pass(61_000)
    const phone = waits('Phone prices')
    await pass(20_100)
    expect(last()).toContain('phone prices')
    expect(await say('tomorrow at ten')).toBe('I will ask you tomorrow at 10.')
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect(new Date(decisions.get(phone.id)!.until!).getHours()).toBe(10)
  })
})

// "Yes, go ahed." to "Rose page background is waiting. Got a minute?" went to the last question of the talk before (real Pro, 2026-12-30).
describe('a yes to "Got a minute?" only opens', () => {
  const border = { question: 'Make the border thin?', options: ['Make it thin', 'Leave it'], spoken: 'The rose page has a border now. Make it thin?' }
  /** The talk before ended with that before them, as [over] says; now Chief has come for another. */
  const after = async (over: 'lost' | 'elsewhere' | 'silence' | 'tap'): Promise<[Decision, Decision]> => {
    const old = waits('Rose page border', border)
    await pass(20_100)
    expect(await say('sure')).toBe(old.spoken)
    talk.line({ over })
    await pass(over === 'lost' || over === 'elsewhere' ? 2 * 60_000 : 11 * 60_000)
    const came = waits('Rose page background', { question: 'Make the background pale?', options: ['Make it pale', 'Leave it'], spoken: 'This is the background. Make it pale?' })
    await pass(30_000)
    expect(last()).toMatch(/Got a minute\?|got a minute\?/)
    return [old, came]
  }
  /** The model stands in the way as it did: it gives their words to the old one. */
  const takesItFor = (d: Decision, heard: string): void => { mind = async () => { await delivery.decide(talk.turn()!, { decision: d.id, words: heard, clear: true }); return '<say></say>' } }
  it.each([['lost', 'Yes, go ahed.'], ['lost', 'Yes.'], ['lost', 'Yes, ahead.'], ['lost', 'Yess go ahet'], ['lost', 'Sure thang.'], ['lost', 'Ừ, lam đi.'], ['elsewhere', 'Yes, go ahed.'], ['silence', 'Yes, go ahed.'], ['tap', 'Yes, go ahed.']] as const)('after a talk that ended by "%s", "%s" is for no decision', async (over, words) => {
    const [old, came] = await after(over)
    takesItFor(old, words)
    await say(words)
    expect(devices.sends).toEqual([])
    expect(last()).toContain('Make it pale?')
    // And once that is put to them, a yes is to that one.
    expect(await say('Yes.')).toMatch(WENT)
    expect(devices.sends).toMatchObject([{ agentId: came.agent, text: expect.stringContaining('This is the background. Make it pale?') }])
  })
  it.each(['Okay, stop everything.', 'Yes, stop them all.', 'Ừ, dừng hết lại.', 'Yes, tell everyone hello.', 'Okay, give me ten.'])('an order behind the yes is no yes to it alone: "%s"', (words) => { expect(opensIt(words)).toBe(false) })
  it('nor for the one it came for, which they have not heard', async () => {
    const [, came] = await after('lost')
    takesItFor(came, 'Yes, go ahed.')
    await say('Yes, go ahed.')
    expect(devices.sends).toEqual([])
  })
  it.each(['Yes, go ahead.', 'No, leave it.', 'Go ahead.', 'Yes, go ahed.', 'No.'])('and a bare "%s" in a talk is for none that was not put to them in it, whatever its choices are called', async (words) => {
    const go = waits('Rose page border', { ...border, options: ['Yes, go ahead', 'No, leave it'] })
    talk.line({ touch: 'talk' })
    talk.line({ heard: { id: 'uh', text: 'uh' } })
    mind = () => '<say>[calm] It is fine.</say>'
    await say('how are things')
    takesItFor(go, words)
    await say(words)
    expect(devices.sends).toEqual([])
  })
})

describe('when the agent’s computer refuses an answer after the read-back', () => {
  it.each([
    ['book', 'Delete the old menu?', 'Publish the flyer?', 'Yes.', "Site's question changed. I didn't send your answer."],
    ['screen', 'Delete the archive?', 'Publish the flyer?', 'Yes.', "Site's question changed. I didn't send your answer."],
    ['book', 'Xóa bản nháp cũ nhé?', 'Đăng tờ quảng cáo nhé?', 'Đồng ý.', 'Câu hỏi của Site đã đổi. Chưa gửi câu trả lời.'],
    ['screen', 'Xóa kho lưu cũ nhé?', 'Đăng tờ quảng cáo nhé?', 'Ừ.', 'Câu hỏi của Site đã đổi. Chưa gửi câu trả lời.'],
  ])('says nothing went when the %s changed after "%s"', async (where, question, later, yes, expected) => {
    const site = agents[0]!, options = yes === 'Yes.' ? ['Yes', 'No'] : ['Có', 'Không']
    const screen = where === 'screen'
    const { n } = reader.write(site, 'agent', question, screen ? { state: 'asking', question: { id: 's1', text: question, options } } : {})
    const d = decisions.add({ kind: 'ship', agent: site.id, message: n, question, options, spoken: question, facts: [], pick: 0, yes: 0, no: 1, why: '', topic: question })
    talk.line({ touch: 'next', decision: d.id })
    await pass(50)
    expect(await say(yes)).toMatch(/Site.*\?$/)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    if (screen) {
      reader.change(site, { state: 'asking', question: { id: 's2', text: later, options } })
    } else {
      const other = new Book(folder('bbbbbbcc')), here = new Book(dir)
      other.write('decisions', { ...d, question: later, spoken: later })
      other.readOn(); here.readOn()
      const had = here.have()
      here.take(other.after(had, 1e6).lines, had)
      decisions.shared()
      expect(decisions.get(d.id)?.question).toBe(later)
    }
    const open = screen ? { requestId: 's2', permission: false, questions: [{ key: later, q: later, options, multi: false, canText: true }] } : undefined
    const type = vi.fn(async () => ({ ok: true as const, held: false }))
    const gate = new ChiefAnswers({
      file: join(dir, 'answers.json'), refresh: async () => {}, now: Date.now, log: () => {}, stop: async () => ({}),
      place: async () => ({ conversation: 's1', said: [{ from: 'agent', words: digest(question) }], turn: '7', rests: true }),
      question: () => open, asked: async () => open, asksOutside: () => undefined, answer: type, words: type,
    })
    const take = vi.fn((to: Parameters<FakeDevices['send']>[0]) => gate.take({ ...to, id: 'answer' }))
    devices.send = take
    expect(await say(yes)).toBe(expected)
    expect(take).toHaveBeenCalledTimes(1)
    expect(type).not.toHaveBeenCalled()
  })
})

describe('after a line that broke, a bare yes or no answers nothing by itself', () => {
  const back = (): void => { talk.line({ over: 'lost' }); talk.line({ touch: 'talk' }) }
  it.each(['Yes.', 'No.', 'Okay.', 'Yes, go ahed.', 'Yes, do it.', "That's right.", 'Ừ.'])('"%s": the question comes once more, and their answer to that goes', async (words) => {
    const [phone] = await there('Phone prices')
    talk.line({ touch: 'next', decision: phone!.id }); await pass(50)
    back()
    mind = async () => { await delivery.decide(talk.turn()!, { decision: phone!.id, words, clear: true }); return '<say></say>' }
    expect(await say(words)).toBe(phone!.spoken)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: phone!.agent }])
  })
  it.each(['Make it thin.', 'Yes, make it thin.', 'Yes, thin.'])('what they choose by its own words goes at once: "%s"', async (words) => {
    const d = waits('Rose page border', { question: 'Make the border thin?', options: ['Make it thin', 'Leave it'], spoken: 'The rose page has a border now. Make it thin?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    back()
    await say(words)
    expect(devices.sends).toMatchObject([{ agentId: d.agent }])
  })
  it.each(['Why not?', 'Sao không?', "No, I don't want that.", 'No, not yet.', 'Never mind.', 'No need.', 'Không cần đâu.', 'Thôi khỏi.', 'Yes, but not today.', 'Yes, tomorrow.', 'Ừ, mai làm.', 'Yes, and please be careful with it.'])('nor does what says nothing of what it answers: "%s"', async (words) => {
    const d = waits('Rose page border', { question: 'Make the border thin?', options: ['Make it thin', 'Leave it'], spoken: 'The rose page has a border now. Make it thin?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    back()
    mind = async () => { await delivery.decide(talk.turn()!, { decision: d.id, words, clear: true }); return '<say></say>' }
    expect(await say(words)).toBe(d.spoken)
    expect(devices.sends).toEqual([])
    expect(isOpen(decisions.get(d.id)!)).toBe(true)
  })
  it('nor once something else was asked and answered in between', async () => {
    const [phone] = await there('Phone prices')
    talk.line({ touch: 'next', decision: phone!.id }); await pass(50)
    back()
    mind = () => '<say>[calm] About an hour.</say>'
    expect(await say('How long will that take?')).toContain('About an hour.')
    expect(await say('Yes.')).toBe(phone!.spoken)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: phone!.agent }])
  })
  it.each(['Why is that?', 'Hello.', 'Yes, no.'])('but once its question was said again, their yes goes: after "%s"', async (words) => {
    const d = waits('Rose page border', { question: 'Make the border thin?', options: ['Make it thin', 'Leave it'], spoken: 'The rose page has a border now. Make it thin?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    back()
    mind = () => '<say>[calm] It looks cleaner. Make it thin?</say>'
    expect(await say(words)).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
    await say('Do it.')
    if (!devices.sends.length) await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: d.agent }])
  })
  it('and not where the Pro did not take the clip that says it again', async () => {
    const d = waits('Rose page border', { question: 'Make the border thin?', options: ['Make it thin', 'Leave it'], spoken: 'The rose page has a border now. Make it thin?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    back()
    mind = () => '<say>[calm] It looks cleaner. Make it thin?</say>'
    devices.takes = () => false
    await say('Why is that?')
    devices.takes = () => true
    await say('Yes.')
    expect(devices.sends).toEqual([])
  })
  describe('of an offer', () => {
    const offers = async (): Promise<string> => {
      mind = () => '<say></say><offer to="Docs">Add the logo to the first page.</offer>'
      talk.line({ touch: 'talk' })
      return await say('the first page of Docs has no logo')
    }
    it.each(['Never mind.', 'Forget it.', 'Drop it.', 'Skip it.', 'Leave it.', 'Cancel that.', 'Bỏ đi.', 'Thôi khỏi.'])('"%s" is no yes, however often they say it', async (words) => {
      expect(await offers()).toBe('Should I tell Docs to add the logo to the first page?')
      back()
      mind = () => '<say></say>'
      await say(words); await say(words); await say(words)
      expect(devices.sends).toEqual([])
    })
    it.each(['Perfect.', 'Great.', 'Wonderful.', 'Tuyệt.', 'Tell them.', 'Ask them.'])('"%s" has it asked once more, and goes the next time', async (words) => {
      const asks = await offers()
      back()
      expect(await say(words)).toBe(asks)
      expect(devices.sends).toEqual([])
      await say('Yes.')
      expect(devices.sends).toMatchObject([{ agentId: agents[1]!.id }])
    })
  })
  it('nor to a question of Chief\'s own', async () => {
    const docs = reader.add('Docs'), asks = 'Should I tell Docs to go on with the page?'
    mind = () => '<say></say><offer to="Docs">Go on with the page.</offer>'
    talk.line({ touch: 'talk' })
    expect(await say('I looked at the page of Docs')).toContain(asks)
    back()
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Go on with the page.', words: 'Yes.' }); return '<say></say>' }
    expect(await say('Yes.')).toBe(asks)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: docs.id }])
  })
  it('nor does it send an order that was read back to them', async () => {
    const d = waits('Guide', { question: 'Publish the guide?', options: ['Publish it now', 'Wait'], spoken: 'The guide is written. Publish it now?' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    const asks = await say('Yes.')
    expect(asks).toMatch(/publish.*\?$/i)
    expect(devices.sends).toEqual([])
    back()
    expect(await say('Yes.')).toBe('Should I ask Site to publish it now?')
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  const readBack = async (question: string, yes: string) => {
    const d = waits('Guide', { question, spoken: question, options: ['Yes', 'No'] })
    talk.line({ touch: 'next', decision: d.id })
    await pass(50)
    const read = await say(yes)
    expect(read).toMatch(/Site.*\?$/)
    expect(devices.sends).toEqual([])
    return { d, read, id: devices.clips.at(-1)!.id }
  }
  it.each([
    ['Publish the map and the guide?', 'Yes.'],
    ['Đăng bản đồ và hướng dẫn nhé?', 'Ừ.'],
  ])('only the whole read-back of "%s" can be confirmed with "%s"', async (question, yes) => {
    const { d, read, id } = await readBack(question, yes)
    talk.line({ speaks: { id, voice: 90, began: 120 } })
    await pass(Math.ceil(read.length * 1000 / 30))
    talk.line({ said: { id, ok: false } })
    await say(yes)
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it('a complete read-back still takes a yes once', async () => {
    const { d, id } = await readBack('Publish the map and the guide?', 'Yes.')
    talk.line({ said: { id, ok: true } })
    await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: d.agent }])
  })
  it.each([['Publish the map and the guide?', 'Yes.', 'Be quiet for an hour.'], ['Đăng bản đồ và hướng dẫn nhé?', 'Ừ.', 'Im lặng một tiếng nhé.'], ['Delete the old drawings?', 'Yes.', 'I have a client here.']])('a read-back of "%s" cannot take "%s" after "%s"', async (question, yes, wish) => {
    const { d, id } = await readBack(question, yes)
    talk.line({ said: { id, ok: true } })
    await say(wish)
    await pass(50)
    await say(yes)
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it.each([
    ['Publish the map and the guide?', 'Yes.', 'quiet'],
    ['Đăng bản đồ và hướng dẫn nhé?', 'Ừ.', 'quiet'],
    ['Delete the old drawings?', 'Yes.', 'back'],
    ['Xóa các bản vẽ cũ nhé?', 'Ừ.', 'back'],
  ])('a read-back of "%s" cannot take "%s" after quiet starts (%s)', async (question, yes, interruption) => {
    const { d, id } = await readBack(question, yes)
    talk.line({ said: { id, ok: true } })
    talk.line({ pro: true, quiet: true })
    if (interruption === 'back') talk.line({ pro: true, quiet: false })
    await pass(50)
    await say(yes)
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it('nor at another computer, where Chief began anew after it', async () => {
    const old = waits('Rose page border', { question: 'Make the border thin?', options: ['Yes', 'No'], spoken: 'The rose page has a border now. Make it thin?' })
    const other = new Book(folder('bbbbbbcc')), here = new Book(dir), t = (ago: number): string => new Date(Date.now() - ago).toISOString()
    const come = (): void => { other.readOn(); here.readOn(); const had = here.have(); here.take(other.after(had, 1e6).lines, had); talk.shared() }
    other.write('talk', { t: t(60_000), heard: 'sure', said: old.spoken, stands: { asks: old.id } }); come()
    const came = waits('Rose page background', { question: 'Make the background pale?', options: ['Make it pale', 'Leave it'], spoken: 'This is the background. Make it pale?' })
    other.write('talk', { t: t(5_000), heard: '', said: 'Rose page background is waiting. Got a minute?', began: [came.id], stands: { opens: [came.id] } }); come()
    talk.line({ touch: 'talk' })
    mind = async () => { await delivery.decide(talk.turn()!, { decision: old.id, words: 'Yes.', clear: true }); return '<say></say>' }
    await say('Yes.')
    expect(devices.sends).toEqual([])
  })
  // That something waits hid it: the voice came 4.2 s after they had asked (2026-12-31).
  it('what an agent was told is known at their pause also where Chief had just come for something', async () => {
    waits('Rose page background', { question: 'Make the background pale?', options: ['Make it pale', 'Leave it'], spoken: 'This is the background. Make it pale?' })
    await pass(60_000)
    expect(devices.clips.at(-1)?.text).toMatch(/ask|minute|question/iu)
    expect(devices.clips.at(-1)?.text).not.toContain('pale')
    devices.made.length = devices.readies.length = 0
    talk.line({ perhaps: { id: 'v1', text: 'What did you just tell Docs?' } })
    await pass(50)
    expect([devices.made, devices.readies]).toEqual([['Nothing was sent lately.'], [['v1', false]]])
  })
  it('at another computer neither, and a tap on the light of another Pro breaks nothing', async () => {
    const [phone] = await there('Phone prices')
    for (const [over, sends] of [['lost', 0], ['elsewhere', 1]] as const) {
      const other = new Book(folder(`bbbbbb0${sends}`)), pro = new FakeDevices()
      const second = openTalk({ book: other, reader, decisions, notes: await openNotes({ book: other, log: () => {} }), delivery: openDelivery({ reader, decisions, devices: pro }), devices: pro, session: { ask: async () => ({ text: '', tokens: 1, run: { out: '', ms: 1 } }), close: async () => {} }, log: () => {} })
      second.line({ touch: 'next', decision: phone!.id }); await pass(50)
      second.line({ over })
      const here = new Book(dir)
      other.readOn(); here.readOn(); const had = here.have(); here.take(other.after(had, 1e6).lines, had)
      talk.shared()
      talk.line({ touch: 'talk' })
      await say('Yes.')
      expect(devices.sends).toHaveLength(sends)
      talk.line({ over: 'silence' })
      await second.close()
      await pass(1_000)
    }
  })
})

describe('the model never puts a decision in its own words', () => {
  const team = (): Decision[] => [
    waits('Shop door key', { question: 'Add the key to the shop door tonight?', options: ['Add it tonight', 'Leave it for now'], spoken: 'The shop door needs its key. Add it tonight?' }),
    waits('Welcome letter', { question: 'Send the welcome letter as written?', options: ['Send it as written', 'Wait'], spoken: 'The welcome letter is written. Send it as it is?' }),
    waits('Guide start', { question: 'Add one page before the first lesson?', options: ['Add it', 'Leave it out'], spoken: 'The guide starts without a word. Add one page before the first lesson?' }),
  ]
  const begin = async (): Promise<Decision[]> => { await talk.close(); const all = team(); await start(); talk.line({ touch: 'talk' }); talk.line({ heard: { id: 'uh', text: 'uh' } }); return all }

  it('what its answer comes near is put whole, by code, and a yes is to that', async () => {
    const [key] = await begin()
    mind = () => '<say>[cheerful] Can you add the key tonight?</say>'
    expect(await say('how is the shop door')).toBe(`Site asks: ${key.spoken}`)
    expect(await say('yes')).toMatch(WENT)
    expect(devices.sends).toMatchObject([{ agentId: key.agent, text: expect.stringMatching(/^Yes|^Add it tonight/) }])
  })

  // A plain "Yes." to what Chief had come for was asked back: the model had put it, and nothing was before them (real Pro, 2026-12-30).
  it.each([['Yes, ahead.', 'The rose page is ready with a frame. Use the green one?'], ['Yes, ahead.', 'Use the green one?'], ['Hm, tell me.', 'The rose page is ready. Should the green one be used?']])('nor what Chief came for: after "%s" to its opening it comes whole, and a yes is to that', async (words, wrote) => {
    const rose = waits('Rose page frame', { question: 'Use the green frame on the rose page?', options: ['Use the green one', 'Take another'], spoken: 'Rose page is ready with a frame. Use the green one?' })
    waits('Ink prices')
    await pass(60_000)
    expect(last()).toMatch(/^Two things need your attention\. First up, /)
    mind = () => `<say>[cheerful] ${wrote}</say>`
    expect(await say(words)).toMatch(/Use the green one\?$/)
    expect(await say('Yes.')).toMatch(WENT)
    expect(devices.sends).toMatchObject([{ agentId: rose.agent, text: expect.stringMatching(/^Yes|^Use the green one/) }])
  })

  it('where the answer has told how it stands, only what is asked comes after it', async () => {
    const agent = agents[0]
    decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', 'The van page is ready.').n, question: 'Publish the van page tonight?', options: ['Yes, publish it', 'No, wait'], facts: [], spoken: 'The van page is ready and all checks pass. Publish it to the testers tonight?', pick: 0, why: 'x', yes: 0, no: 1, topic: 'Van page' })
    talk.line({ touch: 'talk' })
    mind = () => '<say>[cheerful] The van page is ready and all checks pass; the prices are untested.</say>'
    const text = await say('how is the van page coming along')
    expect(text).toMatch(/Publish it to the testers tonight\?$/)
    expect(text.match(/all checks pass/g)).toHaveLength(1)
    expect(await say('yes')).toMatch(/[Ss]hould I ask \w+ to publish/)
    expect(devices.sends).toEqual([])
    await say('yes')
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^Yes, publish it/) }])
  })

  it('and none of it in another language than the talk is in', async () => {
    const agent = agents[0]
    decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', 'The van page is ready.').n, question: 'Publish the van page tonight?', options: ['Yes, publish it', 'No, wait'], facts: [], spoken: 'The van page is ready and all checks pass. Publish it to the testers tonight?', pick: 0, why: 'x', yes: 0, no: 1, topic: 'Van page' })
    talk.line({ touch: 'talk' })
    mind = () => '<say>[cheerful] Trang van page xong rồi, publish tonight được, checks đều pass.</say>'
    expect(await say('van page tới đâu rồi')).not.toMatch(/Publish it to everyone/)
  })

  // Agents and what they ask share their words: "Do you mean Door key or Shop letters?" was met with the shop door's own question, and the order was lost.
  it.each([['Tell the door one to stop.', 'Do you mean Shop door key, or Welcome letter?'], ['Bảo con cửa dừng lại.', 'Shop door key, hay Welcome letter?'], ['Ask the key one how far it is.', 'The one with the shop door key, or the letters?']])('nor what it asks back about an order: "%s"', async (order, asks) => {
    await begin()
    mind = () => `<say>[curious] ${asks}</say>`
    expect(await say(order)).toBe(asks)
    expect(devices.sends).toEqual([])
  })

  it('and a question of theirs is answered, never met with one that they did not bring up', async () => {
    await begin()
    const wrote = ['<say>[curious] Add the key tonight, or leave it for now?</say>', '<say>[cheerful] Four.</say>']
    mind = () => wrote.shift()!
    expect(await say("How many days are in May?")).toBe('Four.')
    expect(asked[1]).toContain('Answer only what they asked: "How many days are in May?"')
    // What it said beside that is said.
    mind = () => '<say>[cheerful] Mail is done with the letters. Can you add the key tonight?</say>'
    expect(await say('how is Mail')).toBe('Mail is done with the letters.')
    expect(await say('okay')).not.toMatch(WENT)
    expect(devices.sends).toEqual([])
  })

  it('what would you do, and do that, with none before them: the first of what was named is put, never "say it once more"', async () => {
    const [key, letter] = await begin()
    expect(await say('what would you do')).toBe(key.spoken)
    talk.line({ over: 'silence' })
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] The letter first, and then the key.</say>'
    await say('how is Mail')
    talk.line({ over: 'silence' })
    talk.line({ touch: 'talk' })
    decisions.close(letter.id, 'moved_on')
    mind = () => '<say>[calm] Two are ready.</say>'
    expect(await say('how is Mail')).toBe('Two are ready.')
    expect(devices.sends).toEqual([])
  })

  it('who says the one, or its topic, and then something, answers that question', async () => {
    const [key, , guide] = await begin()
    expect(await say('the guide one, use two pages')).toMatch(new RegExp(guide.agent ? '^(?:Sent|Done|It is with|[^.?!]+, sent to )' : ''))
    expect(await say('the shop door key, tonight')).toMatch(/^The shop door key, tonight, sent to /)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['the guide one, use two pages', 'the shop door key, tonight'])
    expect([decisions.get(guide.id)!.how, decisions.get(key.id)!.how]).toEqual(['said', 'said'])
    expect(asked).toEqual([])
  })

  it('by its agent\'s name alone they are asked, and a no with a reason is a no: it is not sent, and nothing is said after them', async () => {
    await begin()
    expect(await say('for Site, use the blue key')).toMatch(/^(?:Sent|Done|It is with|Shall I tell Site)/)
    const sends = devices.sends.length
    expect(await say('Docs, use the blue paper')).toBe('Shall I tell Docs: use the blue paper?')
    expect(await say('no, Docs is fine')).toBe("Nothing sent.")
    expect(devices.sends).toHaveLength(sends)
  })
})

// "Tell Docs to stop" was typed into "Delete them?" on its screen (2026-12-30).
describe('an order for an agent that asks something on its screen', () => {
  const REMOVE = 'Delete the old garden pages?', PUT = 'The old garden pages are in the way. Delete them?'
  let docs: ChiefAgent
  /** Docs asks that on its screen; [isKnown]: and Chief has it as a decision. */
  const asks = async (isKnown = true, options = ['Yes', 'No']): Promise<Decision | undefined> => {
    docs = agents[1]!
    const { n } = reader.write(docs, 'agent', `${REMOVE}\n${options.map((one) => `- ${one}`).join('\n')}`, { state: 'asking', question: { id: 'q1', text: REMOVE, options } })
    let left = 0
    devices.taking = async (to) => ((to as { question?: unknown }).question ? { ok: true } : { ok: true, held: true, asks: true, id: `w${++left}` })
    const d = isKnown ? decisions.add({ kind: 'delete', agent: docs.id, message: n, question: REMOVE, options, facts: [], spoken: PUT, pick: 1, yes: 0, no: 1, why: 'x' }) : undefined
    talk.changed()
    talk.line({ touch: 'talk' }); await pass(50)
    return d
  }
  it('waits, and they hear that with the question last, which their next word answers', async () => {
    const d = (await asks())!
    expect(await say('tell Docs to stop until tomorrow')).toBe(`I'll pass your message to Docs once this question closes. ${PUT}`)
    expect(devices.abouts).toEqual([undefined])
    expect(decisions.get(d.id)!.how).toBeUndefined()
    await say('no')
    expect([devices.sends.at(-1)!.agentId, devices.abouts.at(-1)]).toMatchObject([docs.id, { screen: { id: 'q1' }, option: 'No' }])
    expect([decisions.get(d.id)!.call, devices.dropped]).toEqual([1, []])
  })
  it('and where the question is not read yet, that it stands on its screen', async () => {
    await asks(false)
    expect(await say('tell Docs to stop until tomorrow')).toBe("Docs has a question open. I'll pass your message along when it closes.")
    expect(await say('did Docs get it')).toBe("Docs has a question open. I'll pass your message along when it closes.")
    docs = reader.agent(docs.id)!
    reader.change(docs, { state: 'working', question: undefined })
    talk.line({ sent: { id: 'w1', agentId: docs.id, ok: true } }); await pass(50)
    expect(await say('did Docs get it')).toBe('Docs has it: stop until tomorrow.')
  })
  it('"Actually, no need." has it go nowhere, as "Never mind." does, where its question is not before them', async () => {
    await asks(false)
    await say('tell Docs to stop until tomorrow')
    expect(await say('Actually, no need.')).toMatch(/^I canceled it before it reached Docs\./)
    expect([devices.dropped, devices.sends.length]).toEqual([['w1'], 1])
  })
  it.each(['Never mind.', 'Forget it.', 'Cancel that.', 'Drop it.', "Don't send that.", 'Actually, cancel my message.'])('goes nowhere after "%s", which is no answer to the question', async (words) => {
    const d = (await asks())!
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toBe("I canceled it before it reached Docs. Docs still needs an answer.")
    expect([devices.dropped, devices.sends.length, decisions.get(d.id)!.how]).toEqual([['w1'], 1, undefined])
    // Known for good, and nothing is asked about it.
    await talk.close()
    await start()
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('did Docs get it')).toBe('It did not reach Docs.')
  })
  it.each(["No, don't tell Docs.", "Don't tell Docs to stop.", "Don't send it to Docs.", 'Cancel the message to Docs.', 'Never mind the message.', 'Wait, no, never mind.', 'Đừng gửi cho Docs nữa.'])('goes nowhere after "%s" too', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(/^(?:I canceled it before it reached Docs\. Docs still needs an answer\.|Đã hủy trước khi tin nhắn đến Docs\. Docs vẫn đang chờ trả lời\.)$/)
    expect([devices.waiting_.size, devices.sends.length]).toEqual([0, 1])
  })
  it.each(['No.', 'Không.', "Don't."])('waits on after "%s", which answers the question', async (words) => {
    const d = (await asks())!
    await say('tell Docs to stop until tomorrow')
    await say(words)
    expect([devices.dropped, devices.abouts.at(-1)?.option, decisions.get(d.id)!.call]).toEqual([[], 'No', 1])
  })
  it.each(["No, don't.", 'No, leave them.', "No, don't delete them.", 'Skip it.'])('waits on after "%s", which is of the question as well', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    await say(words)
    expect([devices.dropped, devices.sends.slice(1).filter(({ text }, i) => { const about = devices.abouts[i + 1]; return about?.screen?.id !== 'q1' || (about.option ?? text.split('\n')[0]) !== words })]).toEqual([[], []])
  })
  it('waits on after what is word for word an option of the question', async () => {
    docs = agents[1]!
    const d = (await asks(true, ['Delete them', 'Cancel that']))!
    await say('tell Docs to stop until tomorrow')
    await say('Cancel that.')
    expect([devices.dropped, decisions.get(d.id)!.call]).toEqual([[], 1])
  })
  it('is dropped by its name later in the talk as well, and "never mind" is of what was said last', async () => {
    for (const [words, isOff] of [["Don't send that to Docs.", true], ['Cancel my message.', true], ['Never mind.', false], ['How is Site?', false]] as const) {
      await asks()
      await say('tell Docs to stop until tomorrow')
      await say('Thanks.')
      await say(words)
      expect([words, devices.waiting_.size]).toEqual([words, isOff ? 0 : 1])
      devices.waiting_.clear()
      talk.line({ over: 'silence' }); await pass(50)
    }
  })
  // "Don't send it." to a newsletter called off what waited for Docs (the review, 2026-12-30).
  it.each(["No, don't send it.", "Don't send it.", "Don't send that.", "Don't tell them.", 'Cancel the message.', 'Cancel the order.', 'Forget the words.', 'Cancel my order.', 'Forget my words.', "Don't tell him about the price.", 'Never tell anyone my address.'])('waits on after "%s" to what another agent asks, or to nothing', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    await say('Thanks.')
    const mail = agents[2]!, options = ['Yes', 'No'], question = 'Send the newsletter to everyone?', { n } = reader.write(mail, 'agent', `${question}\n- Yes\n- No`)
    const d = decisions.add({ kind: 'ship', agent: mail.id, message: n, question, options, facts: [], spoken: `The newsletter is ready. ${question}`, pick: 1, yes: 0, no: 1, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(last()).toContain(question)
    await say(words)
    expect([devices.dropped, devices.waiting_.has('w1')]).toEqual([[], true])
    decisions.close(d.id, 'moved_on')
    talk.line({ over: 'silence' }); await pass(60 * 60_000)
    talk.line({ touch: 'talk' }); await pass(50)
    await say(words)
    expect([devices.dropped, devices.waiting_.has('w1')]).toEqual([[], true])
  })
  it.each(["Yes, but don't tell them.", "No, and don't tell anyone.", 'Never tell Docs anything without asking me.', "Don't tell Docs about the price."])('waits on after "%s", which says more than that', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    await say(words)
    expect(devices.dropped).toEqual([])
  })
  it.each(['Take it back.', 'Take that back.', 'I changed my mind.', 'Forget about Docs.', 'Never mind Docs.', 'Never mind about Docs.'])('goes nowhere after "%s", said right after it', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toBe("I canceled it before it reached Docs. Docs still needs an answer.")
  })
  it.each(["Don't tell Docs, tell Site to stop until tomorrow.", 'Never mind Docs, tell Site to stop until tomorrow.'])('goes nowhere where another is to have it, and they hear both: "%s"', async (words) => {
    await asks()
    const { taking } = devices
    devices.taking = async (to) => (to.agentId === docs.id ? taking(to) : { ok: true })
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(/^I canceled it before it reached Docs\. \S/)
    expect([devices.dropped, devices.sends.slice(1).map(({ agentId }) => agentId)]).toEqual([['w1'], [agents[0]!.id]])
  })
  it.each(['Never mind, okay.', "Never mind, that's fine.", 'Never mind. Okay.', "Don't send it, okay.", "Don't tell Docs, okay.", 'Take it back, sure.', 'Cancel that, yes.', 'Đừng nhắn Docs, được rồi.', 'Hủy đi, ok.'])('goes nowhere after "%s", which is no yes to the question', async (words) => {
    const d = (await asks())!
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(/^(?:I canceled it before it reached Docs\. Docs still needs an answer\.|Đã hủy trước khi tin nhắn đến Docs\. Docs vẫn đang chờ trả lời\.)$/)
    expect([devices.dropped, devices.sends.length, decisions.get(d.id)!.how]).toEqual([['w1'], 1, undefined])
  })
  it.each(['Never mind, say that again.', 'Never mind, continue.', 'Never mind, go on.', 'Never mind, next one.', 'Never mind, what waits?', 'Never mind, louder please.'])('is said to go nowhere at once, and once, after "%s"', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    const said = await say(words)
    expect(said).toMatch(/^I canceled it before it reached Docs\./)
    expect([said.match(/canceled/g)!.length, /pass your message/.test(said)]).toEqual([1, false])
  })
  it('is said to wait no more once it is dropped, whatever was said in between, and what waits on is', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    await say('did Docs get it?')
    expect(await say('Never mind, say that again.')).toBe("I canceled it before it reached Docs.")
    talk.line({ over: 'silence' }); await pass(50)
    devices.waiting_.clear()
    let n = 10
    devices.taking = async () => ({ ok: true, held: true, asks: true, id: `w${++n}` })
    talk.line({ touch: 'talk' }); await pass(50)
    await say('tell Site and Docs to stop until tomorrow')
    if (!devices.waiting_.size) await say('yes')
    expect(await say("Don't tell Docs, say that again.")).toBe("I canceled it before it reached Docs. I'll pass your message to Site when its question closes.")
    expect(await say('Never mind, say that again.')).toBe("I canceled it before it reached Site. I canceled it before it reached Docs.")
  })
  it('is said to be there, not waiting, where it went before they want that said again', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    await say('did Docs get it?')
    talk.line({ sent: { id: 'w1', agentId: docs.id, ok: true } }); await pass(50)
    expect(await say('Say that again.')).toMatch(/Docs has it/)
  })
  it.each(['Never mind, louder please.', 'Never mind.', 'Never mind, continue.', 'Never mind, say that again.'])('is said to go nowhere with the next answer where the Pro did not take the first: "%s"', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    devices.takes = () => false
    await say(words)
    await pass(8_000)
    devices.takes = () => true
    expect(await say('How is Site?')).toMatch(/^I canceled it before it reached Docs\./)
    expect(await say('How is Site?')).not.toContain('canceled')
  })
  it('is said to go nowhere with the next answer, where they spoke on before they heard it', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    let known = (_isOff: boolean | undefined): void => {}
    devices.drop = async () => new Promise((resolve) => { known = resolve })
    talk.line({ heard: { id: 'n1', text: 'Never mind.' } }); await pass(50)
    talk.line({ heard: { id: 'n2', text: 'did Site get it' } }); await pass(50)
    known(true); await pass(50)
    expect([last(), await say('did Site get it')].join(' ').match(/I canceled it before it reached Docs\./g)).toHaveLength(1)
  })
  it.each([['Never mind, no.', /^I canceled it before it reached Docs\. \S/, ['No']], ['Never mind. Delete them.', /^I canceled it before it reached Docs\. Shall I tell Docs: delete them\?$/, []], ['Forget it, keep them.', /^I canceled it before it reached Docs\. \S/, []]] as const)('goes nowhere, and what they say behind that is heard as if said alone: "%s"', async (words, told, sent) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(told)
    expect([devices.dropped, devices.abouts.slice(1).map((about) => about?.option)]).toEqual([['w1'], sent])
  })
  it.each(['Cancel that, tell Docs to keep the logo.', "Don't send that. Tell Docs to keep the logo."])('gives way to the next one for the same agent: "%s"', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(/^I canceled it before it reached Docs\. I'll pass your message to Docs/)
    expect([devices.dropped, devices.sends.map(({ text }) => /logo/.test(text))]).toEqual([['w1'], [false, true]])
  })
  it('is said to be there or not known where it is taken back in the same breath as the next', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    devices.isAway = true
    expect(await say("Don't tell Docs, tell Site to stop until tomorrow.")).toMatch(/^I can't tell whether Docs got it\./)
  })
  it.each(["Don't message Docs.", "Don't ask Docs.", "Don't ask Docs about it.", "Hold on, don't tell Docs.", 'Khỏi nhắn Docs.', 'Thôi khỏi nhắn Docs nữa.', 'Đừng bảo Docs nữa.', 'Đừng nói với Docs.'])('goes nowhere after "%s", as they are told', async (words) => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say(words)).toMatch(/^(?:I canceled it before it reached Docs|Đã hủy trước khi tin nhắn đến Docs)\./)
    expect(devices.waiting_.size).toBe(0)
  })
  it('is never said to go nowhere while it waits on', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    expect(await say("Don't tell Docs about the price.")).toContain("Docs has a question open. I'll pass your message along")
    expect(devices.waiting_.size).toBe(1)
  })
  it.each(["Don't send it.", 'Cancel it.', 'Take it back.', 'Never mind.', "Don't tell them."])('goes nowhere after "%s", right after they asked about it', async (words) => {
    await asks(false)
    await say('tell Docs to stop until tomorrow')
    await say('did Docs get it')
    expect(await say(words)).toBe("I canceled it before it reached Docs. Docs still needs an answer.")
  })
  it('is dropped also where they speak on before that is known', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    let known = (_isOff: boolean | undefined): void => {}
    devices.drop = async () => new Promise((resolve) => { known = resolve })
    talk.line({ heard: { id: 'n1', text: 'Never mind.' } }); await pass(50)
    talk.line({ heard: { id: 'n2', text: 'What time is it?' } }); await pass(50)
    known(undefined); await pass(50)
    expect(readFileSync(join(dir, 'talk.jsonl'), 'utf8')).toContain('"unwanted":["w1"]')
  })
  it('that one of two agents has is said to be there', async () => {
    await asks()
    const { taking } = devices
    devices.taking = async (to) => (to.agentId === agents[1]!.id ? taking(to) : { ok: true })
    await say('tell Site and Docs to stop until tomorrow')
    if (!devices.sends.length) await say('yes')
    expect(await say('Never mind.')).toBe('I canceled it before it reached Docs. Docs still needs an answer. Stop Site?')
  })
  it('that waits at another computer is dropped there, once it hears of that', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    devices.isAway = true
    expect(await say('Never mind.')).toBe("I can't tell whether Docs got it.")
    expect(await say('did Docs get it')).toBe("I can't tell whether Docs got it.")
    // It never went, and nobody asks whether to send it again.
    const clips = devices.clips.length
    talk.line({ sent: { id: 'w1', agentId: docs.id, ok: false } }); await pass(50)
    expect(devices.clips).toHaveLength(clips)
    expect(await say('did Docs get it')).toBe('It did not reach Docs.')
    const line = readFileSync(join(dir, 'talk.jsonl'), 'utf8').split('\n').find((one) => one.includes('unwanted'))
    expect(JSON.parse(line!)).toMatchObject({ unwanted: ['w1'] })
  })
  it('that went meanwhile is not said to be canceled', async () => {
    await asks()
    await say('tell Docs to stop until tomorrow')
    devices.waiting_.clear()
    expect(await say('Never mind.')).toBe('Stop Docs?')
    await say('tell Docs to stop until tomorrow')
    devices.isAway = true
    expect(await say('Never mind.')).toBe("I can't tell whether Docs got it.")
  })
  it('of an idea of Chief\'s own waits so too', async () => {
    await asks(false)
    decisions.add({ kind: 'idea', agent: docs.id, message: 0, question: 'Have Docs sort the photos?', options: ['Yes, do it', 'No, leave it'], order: 'Sort the photos.', facts: [], spoken: 'Shall I have Docs sort the photos?', pick: 0, yes: 0, no: 1, why: 'x' })
    talk.line({ touch: 'next', decision: decisions.open().find((d) => d.kind === 'idea')!.id }); await pass(50)
    expect(await say('yes')).toContain("Docs has a question open. I'll pass your message along when it closes.")
    expect([devices.sends.map(({ agentId }) => agentId), devices.abouts]).toEqual([[docs.id], [undefined]])
  })
})

// The owner, 2026-12-31: what they plainly want is done, and no leave is asked for it.
describe('what did not arrive goes once more by itself', () => {
  const docs = (): ChiefAgent => agents.find(({ name }) => name === 'Docs')!
  const gone = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
  const asks = (): string[] => devices.clips.map(({ text }) => text).filter((text) => /did not arrive|didn't reach|never (?:reached|arrived)/.test(text))
  const order = async (words = 'Tell Docs to stop the tests.', then: object = { ok: true, held: true, id: 'h1' }): Promise<void> => {
    devices.taking = async () => then as never
    talk.line({ touch: 'talk' }); await pass(50); await say(words)
  }
  const loses = (id = 'h1'): void => talk.line({ sent: { id, agentId: docs().id, ok: false, again: true } })
  it.each(['in the talk', 'after it', 'after a new start'])('%s: the very same words, at once, and they hear nothing of it', async (when) => {
    await order()
    if (when !== 'in the talk') { talk.line({ over: 'end' }); await pass(60_000) }
    if (when === 'after a new start') { await talk.close(); await start() }
    const clips = devices.clips.length
    devices.taking = async () => ({ ok: true }); loses(); await pass(100)
    expect(gone()).toEqual(['Stop the tests.', 'Stop the tests.']); expect(devices.sends[1]).toEqual(devices.sends[0])
    if (when === 'in the talk') talk.line({ over: 'end' })
    await pass(60 * 60_000)
    expect([devices.clips.length - clips, devices.sends.length]).toEqual([0, 2])
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Did Docs get my message?')).toBe('Docs has it: stop the tests.')
    await talk.close(); await start(); talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Did Docs get my message?')).toBe('Docs has it: stop the tests.')
  })
  it('an answer goes so too, and its question is settled', async () => {
    const [d] = await there('Beta')
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) as never
    talk.line({ touch: 'next', decision: d!.id }); await pass(50); await say('Yes.'); talk.line({ over: 'end' }); await pass(60_000)
    const clips = devices.clips.length
    devices.taking = async () => ({ ok: true }); talk.line({ sent: { id: 'h1', agentId: d!.agent, ok: false, again: true } }); await pass(30 * 60_000)
    expect([devices.sends.length, decisions.open(), devices.clips.length - clips]).toEqual([2, [], 0])
    expect(devices.sends[1]).toEqual(devices.sends[0])
  })
  it.each([['refused', { ok: false, again: true, why: 'its input is taken' }], ['held, and lost again', { ok: true, held: true, id: 'h2' }]])('%s the second time, they are asked, and it does not go a third time', async (_, then) => {
    await order(); talk.line({ over: 'end' }); await pass(60_000)
    devices.taking = async () => then as never; loses(); await pass(1_000)
    if ('id' in then) { await talk.close(); await start(); loses('h2') }
    await pass(5 * 60_000)
    expect([gone().length, asks()]).toEqual([2, [expect.stringContaining('Your word to Docs did not arrive. Send it again?')]])
  })
  // An agent whose conversation cannot be read may have had them: sent again, it would do the same work twice, and nobody would hear of it.
  it('not where nobody knows whether it arrived: they are asked', async () => {
    await order(); talk.line({ over: 'end' }); await pass(60_000)
    devices.taking = async () => ({ ok: true })
    talk.line({ sent: { id: 'h1', agentId: docs().id, ok: false, reason: LOST.unknown } }); await pass(5 * 60_000)
    expect([gone().length, asks().length]).toEqual([1, 1])
  })
  it('not where something of theirs went to that agent since', async () => {
    await order(); talk.line({ over: 'end' }); await pass(60_000)
    reader.write(docs(), 'person', 'Look at the logo first.', { state: 'working' }); await pass(1_000)
    loses(); await pass(5 * 60_000)
    expect([gone().length, asks()]).toEqual([1, [expect.stringContaining("'Stop the tests' never reached Docs. Still send it?")]])
  })
  it.each(['Actually, no need.', 'No, leave it.'])('nor behind "%s": it does not go once more by itself', async (words) => {
    await order(); devices.taking = async () => ({ ok: true })
    whom = async () => 0; await say(words)
    talk.line({ over: 'end' }); loses(); await pass(1_000)
    expect(gone().filter((one) => one === 'Stop the tests.')).toHaveLength(1)
  })
  it('two that the same agent refused both go, and what goes of the one keeps back nothing of the other', async () => {
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 40_000) }); return { ok: false, again: true, why: 'its input is taken' } }
    for (const words of ['Tell Docs to stop the tests.', 'Tell Docs to add the logo.']) { talk.line({ touch: 'talk' }); await pass(50); void say(words); await pass(5_000); talk.line({ over: 'end' }); await pass(1_000) }
    devices.taking = async (to) => { reader.write(docs(), 'person', to.text, { state: 'working' }); return { ok: true } }
    await pass(10 * 60_000)
    expect([gone().slice(2), asks()]).toEqual([['Stop the tests.', 'Add the logo.'], []])
  })
  it('nothing goes while they speak: it waits until they were heard, and what they took back does not go', async () => {
    await order()
    talk.line({ speaking: true }); devices.taking = async () => ({ ok: true }); loses(); await pass(1_000)
    expect(gone()).toHaveLength(1)
    await say("Never mind, don't tell Docs."); await pass(1_000)
    expect(gone()).toHaveLength(1)
    await order('Tell Docs to add the logo.', { ok: true, held: true, id: 'h2' })
    talk.line({ speaking: true }); devices.taking = async () => ({ ok: true }); loses('h2'); await pass(1_000)
    expect(gone()).toHaveLength(2)
    talk.line({ speaking: false }); await pass(1_000)
    expect(gone().slice(1)).toEqual(['Add the logo.', 'Add the logo.'])
  })
})

describe('words that were held for a busy agent and never got there', () => {
  const heldFor = (id: string): void => { devices.taking = async () => ({ ok: true, held: true, id }) as never }
  const refuses = (): void => { devices.taking = async () => ({ ok: false, again: true, why: 'its input is taken' }) as never }
  it('are asked about once where they did not arrive the second time either, as Chief begins, and go again word for word with a yes alone', async () => {
    const [phone] = await there('Beta')
    heldFor('h1')
    talk.line({ touch: 'next', decision: phone.id })
    await pass(50)
    expect(await say('yes, but not on a Friday')).toMatch(/is busy, and gets it when it finishes/)
    talk.line({ over: 'silence' })
    await pass(5 * 60_000)
    // Chief started again in between: its files know.
    await talk.close()
    await start()
    refuses()
    talk.line({ sent: { id: 'h1', agentId: phone.agent, ok: false, again: true, reason: 'closed' } })
    await pass(21_000)
    expect(last()).toBe('Your answer to Site did not arrive. Send it again?')
    expect(devices.sends).toHaveLength(2)
    devices.taking = async () => ({ ok: true })
    expect(await say('yes please')).toMatch(/^(?:Sent|Told|Done|It is with|They have|[^.?!]+, sent to )/)
    expect(devices.sends).toHaveLength(3)
    expect(devices.sends[2]).toEqual(devices.sends[0])
    expect(decisions.open()).toEqual([])
    talk.line({ over: 'silence' })
    const clips = devices.clips.length
    await pass(3 * 60 * 60_000)
    expect(devices.clips).toHaveLength(clips)
  })

  it('an answer that nobody knew of is never sent again as words alone: its question is still open, and is put as itself', async () => {
    const [phone] = await there('Phone prices')
    devices.taking = async () => ({ ok: false, unknown: true, id: 'h1' }) as never
    talk.line({ touch: 'next', decision: phone.id })
    await pass(50)
    expect(await say('yes, but not on a Friday')).toMatch(/I can't tell whether Site got your answer\./)
    talk.line({ sent: { id: 'h1', agentId: phone.agent, ok: false } })
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(3 * 60 * 60_000)
    expect(JSON.stringify(devices.clips.slice(from))).not.toMatch(/end it again/)
    expect(devices.sends).toHaveLength(1)
  })

  it('are known for good: whether it got there is told as it is, also after a restart and fifty turns later', async () => {
    heldFor('h1')
    talk.line({ touch: 'talk' })
    expect(await say('tell Docs to stop until tomorrow')).toMatch(/is busy/)
    for (let i = 0; i < 60; i++) await say(`how is the page number ${i}`)
    talk.line({ over: 'silence' })
    await talk.close()
    await start()
    refuses()
    talk.line({ sent: { id: 'h1', agentId: agents[1].id, ok: false, again: true } })
    await pass(21_000)
    expect(last()).toBe('Your word to Docs did not arrive. Send it again?')
    await say('no')
    // One that did arrive is had, though it was held.
    heldFor('h2')
    await say('tell Shop to stop until tomorrow')
    expect(await say('did Shop get it')).toContain('is busy')
    talk.line({ sent: { id: 'h2', agentId: agents[2].id, ok: true } })
    await pass(50)
    expect(await say('did Shop get it')).toBe('Shop has it: stop until tomorrow.')
    await talk.close()
    await start()
    expect(await say('did Shop get it')).toBe('Shop has it: stop until tomorrow.')
  })

  it('are told at once in a talk, stay in the list with a no, and one that arrived is nothing to say', async () => {
    const [phone, button] = await there('Beta', 'Button edges')
    heldFor('h1')
    talk.line({ touch: 'next', decision: phone.id })
    await pass(50)
    await say('no')
    heldFor('h2')
    talk.line({ touch: 'next', decision: button.id })
    await pass(50)
    await say('yes')
    const clips = devices.clips.length
    talk.line({ sent: { id: 'h2', agentId: button.agent, ok: true } })
    await pass(50)
    expect(devices.clips).toHaveLength(clips)
    refuses()
    talk.line({ sent: { id: 'h1', agentId: phone.agent, ok: false, again: true } })
    await pass(50)
    expect(last()).toBe('Your answer to Site did not arrive. Send it again?')
    expect(await say('no')).toBe('Nothing sent.')
    expect(devices.sends).toHaveLength(3)
    expect(decisions.open().map((d) => d.topic)).toEqual(['Beta'])
  })
})

describe('the talk', () => {
  it('ends with a goodbye, and goes on after thanks', async () => {
    talk.line({ touch: 'talk' })
    expect(await say('thanks')).toBe('My pleasure.')
    expect(devices.clips.at(-1)).not.toHaveProperty('ends')
    const byes = []
    for (const words of ["that's all", 'thanks, bye', 'thế thôi nhé']) {
      byes.push(await say(words))
      expect(devices.clips.at(-1), words).toHaveProperty('ends', true)
      talk.line({ over: 'end' })
      talk.line({ touch: 'talk' })
    }
    expect(new Set(byes).size).toBe(3)
    expect([...steps.values()].filter((one) => one.kind === 'conversation').map((one) => one.ended)).toEqual(['goodbye', 'goodbye', 'goodbye', undefined])
  })

  it('begun by a tap is for Chief in its first words, whatever they are about: a slow model is no silence', async () => {
    mind = () => new Promise(() => {}) as never
    talk.line({ touch: 'talk' })
    talk.line({ heard: { id: 'bank', text: 'did the bank call back?' } })
    await pass(4_100)
    expect(devices.pieces.map((one) => one.text)).toEqual(['Let me look that up.'])
    await pass(21_000)
    expect(last()).toMatch(/^Let me look that up\. I can't think right now\./)
    // Later in it the same words may be for somebody in the room.
    talk.line({ heard: { id: 'match', text: 'did you see the match last night?' } })
    await pass(26_000)
    expect(devices.clips).toHaveLength(1)
  })

  it('gives words for somebody else no answer and no more time, and what is for Chief twenty seconds anew', async () => {
    talk.line({ touch: 'talk' })
    mind = () => '<say></say>'
    expect(await say('no, Peter, the blue ones, over there')).toBe('')
    expect([devices.ends, devices.missed]).toEqual([1, 1])
    expect(await say('uh')).toBe('')
    expect([devices.ends, devices.missed]).toEqual([2, 2])
    expect(await say('never mind')).toBe('')
    expect([devices.ends, devices.missed]).toEqual([3, 2])
    expect(devices.sends).toEqual([])
  })

  it('never says the room back to it: an echo is no answer, and opens no twenty seconds more', async () => {
    talk.line({ touch: 'talk' })
    await say('how is Site')
    const clips = devices.clips.length
    for (const [heard, back] of [['And a ladder. No.', 'A ladder. No.'], ['My name is Peter.', 'Your name is Peter.'], ['the blue teapot. Cut the lid, new lid.', 'The blue teapot. Cut the lid, new lid.'], ['no, over there', "That's for someone else in the room."]]) {
      mind = () => `<say>[calm] ${back}</say>`
      expect(await say(heard), heard).toBe('')
    }
    expect([devices.clips.length, devices.ends]).toEqual([clips, 4])
  })

  it('leaves it to the model whether a question is for it: nobody who asks Chief something gets silence from code', async () => {
    talk.line({ touch: 'talk' })
    await say('how is Site')
    mind = () => '<say>[sorry] I only follow your agents, so I do not know.</say>'
    for (const words of ['When does the ferry leave?', 'is it raining?', 'what is for lunch?']) expect(await say(words), words).toBe('I only follow your agents, so I do not know.')
    // Of what a person saw or did, it is for a person.
    const models = asked.length
    expect(await say('did you see the match last night?')).toBe('')
    expect(asked).toHaveLength(models)
  })

  it('to "got a minute?" leaving it is not now: "Hard to say. Let\'s skip that for now."', async () => {
    waits('Phone prices')
    await pass(20_100)
    expect(last()).toMatch(/phone prices/i)
    expect(await say("Hard to say. Let's skip that one for now.")).toBe("I won't disturb you now.")
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
  })

  it('takes "chào" for a goodbye once they have talked, and for a hello before that', async () => {
    talk.line({ touch: 'talk' })
    expect(await say('chào em')).not.toMatch(/^Chào nhé|^Bye/)
    expect(devices.clips.at(-1)).not.toHaveProperty('ends')
    await say('cảm ơn')
    const models = asked.length
    await say('chào nhé')
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
    expect(asked).toHaveLength(models)
  })

  it('waits for the rest of what a pause cut in the middle, and hears it as one', async () => {
    talk.line({ touch: 'talk' })
    mind = () => '<say>[happy] Three to one, by its last word.</say>'
    const hears = async (...parts: string[]): Promise<string> => { for (const part of parts.slice(0, -1)) expect(await breaksOff(part)).toMatch(/^$|… (?:what|gì)\?$/); return await say(parts.at(-1)!) }
    expect(await hears('What is the state of', 'the print shop')).toBe('Three to one, by its last word.')
    expect(asked.at(-1)).toContain('They said: "What is the state of the print shop"')
    // Put together from two recordings, an order goes with their yes.
    expect(await hears('tell Docs to', 'wait until tomorrow')).toMatch(/Docs.*\?$/)
    expect(devices.sends).toEqual([])
    await say('yes')
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^Wait until tomorrow\./) }])
    // An order that stops at the name is half of one too, with the transcriber's full stop as well.
    expect(await hears('Tell Docs.', 'to stop at noon')).toMatch(/Docs: stop at noon\?$/)
    await say('no')
    expect(await hears('bảo Docs', 'đợi đến mai')).toMatch(/Docs: đợi đến mai/)
    await say('thôi')
    devices.sends.length = 1
    // Nothing is done on the half of it.
    const heard_: string[] = []
    for (const words of ['how about the', 'I want', 'can you ask', 'hỏi thằng', 'cái vụ']) { heard_.push(await breaksOff(words)); await pass(13_000) }
    // Asked for once in a row: a room that hums is not asked each time.
    expect(heard_.filter((one, i) => one && heard_[i + 1])).toEqual([])
    expect(heard_.join(' ').trim()).toMatch(/^(?:[^?]+… what\?)?$/)
    expect(devices.sends).toHaveLength(1)
    // What takes it back is that, and not its end. Chief had asked for the rest of it.
    expect(await hears('tell Docs to', 'never mind')).toBe('Nothing sent.')
    expect(devices.sends).toHaveLength(1)
  })

  describe('a limit alone, to a question that nobody has said yes to', () => {
    const to = async (words: string): Promise<string> => { const [edges] = await there('Button edges'); talk.line({ touch: 'next', decision: edges.id }); await pass(50); return say(words) }
    it.each([['until six', 'Shall I tell Site: until six?'], ['By Friday.', 'Shall I tell Site: by Friday?'], ['except the small ones', 'Shall I tell Site: except the small ones?'], ['only for the kitchen', 'Shall I tell Site: only for the kitchen?'], ['trừ mấy cái nhỏ', 'Nói Site: trừ mấy cái nhỏ nhé?']])('"%s" is read back, and goes with the next yes', async (words, back) => {
      expect([await to(words), devices.sends]).toEqual([back, []])
      await say('yes')
      expect(devices.sends).toMatchObject([{ text: expect.stringMatching(new RegExp(`^${words}`, 'i')) }])
    })
    it('a no to that sends nothing', async () => { await to('until six'); await say('no'); expect(devices.sends).toEqual([]) })
    it.each(['Yes, until six.', 'wait until Monday', 'hold it until Monday', 'Tell Docs to wait until six.'])('with a yes before it, a verb or a name it goes as ever: "%s"', async (words) => { await to(words); expect(devices.sends).toHaveLength(1) })
  })
  // "Sure. Just", and "And just?" nine seconds later, which nobody could answer (the owner's first day, 2026-12-30).
  describe('of an answer that they broke off', () => {
    const begins = async (words: string): Promise<void> => { const [phone] = await there('Phone prices', 'Button edges'); talk.line({ touch: 'next', decision: phone.id }); await pass(50); said = await breaksOff(words) }
    /** What Chief said as they had broken off: by then they have been silent for twelve seconds. */
    let said = ''
    const later = async (ms: number): Promise<string> => { const from = devices.clips.length; await pass(ms); return devices.clips.slice(from).map(({ text }) => text).join(' ') }
    it.each(['sure. Just', 'yes, but', 'okay, and', 'yes, but only', 'yeah, maybe', 'no, because', 'yes, I', 'okay, so', 'ừ, mà', 'được, chỉ'])('"%s": with nothing behind it that is not lost, and is said back', async (words) => {
      await begins(words)
      // Where a limit was to come they are asked for it, as a yes to the whole would leave it out.
      expect(said).toMatch(/(?:but|chỉ|and)(?: only)?$/u.test(words) ? /^(?:But what|And what|Chỉ sao)\? / : /, (?:to Site|gửi Site nhé)\?$/)
      expect(devices.sends).toEqual([])
    })
    it('what they add to that belongs to it', async () => {
      await begins('yes, but')
      await pass(1_500)
      expect(await say('not in Europe')).toMatch(/yes, but not in Europe\?$/i)
      expect(await later(9_000)).toBe('')
      expect(devices.sends).toEqual([])
      await say('yes')
      expect(devices.sends).toEqual([expect.objectContaining({ text: expect.stringMatching(/^yes, but not in Europe/i) })])
    })
    it('where they go on just then the Pro refuses it: the rest belongs to it all the same', async () => {
      devices.takes = ({ text }) => !/^But what/.test(text)
      await begins('yes, but')
      expect(said).toBe('')
      devices.takes = () => true
      expect(await say('not in Europe')).toMatch(/yes, but not in Europe\?$/i)
      expect(devices.sends).toEqual([])
    })
    it('and what they add once they have heard it belongs to it as well', async () => {
      await begins('yes, but')
      expect(said).toMatch(/^But what\? /)
      expect(await say('not in Europe')).toMatch(/yes, but not in Europe\?$/i)
      expect(devices.sends).toEqual([])
    })
    describe('with another question before them it is not carried over to that one', () => {
      const two = async (): Promise<[Decision, Decision]> => { const [phone, edges] = await there('Phone prices', 'Button edges'); return [phone, edges] }
      const opens = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await pass(50) }
      it.each([['yes, but', 'until six'], ['được, nhưng', 'đến sáu giờ'], ['okay, and', 'by Friday']])('"%s" to the first, and "%s" to the second', async (half, rest) => {
        const [first, second] = await two()
        await opens(first)
        expect(await breaksOff(half)).toMatch(/\?/)
        talk.line({ over: 'tap' })
        await opens(second)
        // Their own words, and nothing of what they had begun to say to the first.
        expect(await say(rest)).not.toMatch(/(?:yes|okay|được),? (?:but|and|nhưng)/i)
        for (const { text } of devices.sends) expect(text.split('\n')[0]).toBe(rest)
      })
      it('nor where they went to the other at once', async () => {
        const [first, second] = await two()
        await opens(first)
        await breaksOff('yes, but')
        await opens(second)
        expect(await later(9_000)).not.toMatch(/But what/)
        expect(await say('until six')).not.toMatch(/yes, but/i)
        for (const { text } of devices.sends) expect(text.split('\n')[0]).toBe('until six')
      })
      it('an answer broken off to the second is asked for as that', async () => {
        const [first, second] = await two()
        await opens(first)
        await breaksOff('yes, but')
        talk.line({ over: 'tap' })
        await opens(second)
        expect(await breaksOff('okay, and')).toMatch(/^And what\? /)
        expect(devices.sends).toEqual([])
      })
    })
    it.each([['yes, but', 'okay, and'], ['okay, so', 'yes, but'], ['ừ, mà', 'được, chỉ']])('"%s", and then "%s": the second try does not meet silence', async (first, second) => {
      await begins(first)
      await later(4_000)
      expect(`${await say(second)}${await later(4_000)}`).toMatch(/\?$/)
      expect(devices.sends).toEqual([])
    })
    it('another question of theirs is not taken for the rest', async () => {
      await begins('yes, but')
      expect(await say('how is Shelf')).not.toMatch(/, to \w+\?$/)
      expect(await later(9_000)).toBe('')
    })
  })

  it('that is over has no question before them: an answer to it is no answer any more, and it is put to them again', async () => {
    const [phone] = await there('Phone prices', 'Button edges')
    for (const [over, words] of [['silence', 'yes'], ['tap', 'no'], ['end', 'yes, do it']] as const) {
      talk.line({ touch: 'next', decision: phone.id })
      await pass(50)
      talk.line({ over })
      await pass(60_000)
      talk.line({ touch: 'talk' })
      expect(await say(words), words).toBe(phone.spoken)
      expect(devices.sends).toEqual([])
      talk.line({ over: 'silence' })
    }
    // A name that is only mentioned answers nothing, whatever a model makes of it.
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] Good to hear.</say>'
    expect(await say('No, Site is fine.')).toBe('Good to hear.')
    talk.line({ over: 'silence' })
    // Its last words can still be heard again, and on another computer it is over as well.
    talk.line({ touch: 'talk' })
    expect(await say('say that again')).toBe('Good to hear.')
    talk.line({ touch: 'next', decision: phone.id })
    await pass(50)
    talk.line({ over: 'silence' })
    await talk.close()
    await start()
    talk.line({ touch: 'talk' })
    expect(await say('yes')).toBe(phone.spoken)
    expect(devices.sends).toEqual([])
    // Asked in this one, it is what a yes is to; and where only the cable was lost the talk goes on.
    // It comes once more, as the line had broken, and the yes to that is one.
    talk.line({ over: 'lost' })
    talk.line({ touch: 'talk' })
    expect(await say('yes')).toBe(phone.spoken)
    expect(devices.sends).toEqual([])
    expect(await say('yes')).toMatch(WENT)
    expect(devices.sends).toHaveLength(1)
  })

  it.each([['tap', [false, true], 10], ['silence', [false], 1]] as const)('over by a %s, after Chief started again too (%s), Chief begins none for %d minutes', async (over, starting, minutes) => {
    const [phone] = await there('Phone prices')
    for (const starts of starting) {
      talk.line({ touch: 'next', decision: phone!.id }); await pass(50)
      talk.line({ over })
      if (starts) { await talk.close(); await start() }
      const from = devices.clips.length
      waits('Button edges'); talk.changed()
      await pass((minutes - 1) * 60_000 + 30_000)
      expect(devices.clips).toHaveLength(from)
      await pass(2 * 60_000)
      expect(devices.clips.length).toBeGreaterThan(from)
      talk.line({ over: 'silence' })
      for (const d of decisions.open()) if (d.id !== phone!.id) decisions.close(d.id, 'moved_on')
      await pass(11 * 60_000)
    }
  })

  describe('a reminder promised aloud', () => {
    const at = (hour: number, minute: number, second = 0) => new Date(2026, 11, 29, hour, minute, second).getTime()
    const until = (time: number) => pass(time - Date.now())
    const askMail = async (time: number, due?: number) => {
      vi.setSystemTime(time)
      const d = waits('Newsletter subject', {
        agent: agents[3]!.id, message: reader.write(agents[3]!, 'agent', 'Which subject line should I use?').n,
        question: 'Which subject line?', spoken: 'Subject line: go with "Winter glaze is here"?',
        ...(due && { due: new Date(due).toISOString() }),
      })
      talk.line({ touch: 'next', decision: d.id })
      await pass(50)
      return d
    }

    it.each([
      ['Remind me at two.', 'Weren’t you going to ask me something at two?', /newsletter|subject/i],
      ['Nhắc lại lúc 2 giờ chiều nhé.', 'Lúc 2 giờ chiều định hỏi gì?', /tiêu đề|thư|newsletter|subject/i],
    ] as const)('keeps the promise through an idle desk and a restart for %s', async (words, ask, topic) => {
      const d = await askMail(at(10, 34, 22))
      expect(await say(words)).toMatch(/2|14:00/)
      expect(decisions.get(d.id)?.until).toBe(new Date(at(14, 0)).toISOString())
      talk.line({ over: 'tap' })
      reader.is = { ...reader.is, there: false, lastWord: new Date(Date.now()).toISOString() }
      await until(at(13, 59))
      await talk.close()
      await start()
      const before = devices.clips.length
      await until(at(14, 0) - 1)
      expect(devices.clips).toHaveLength(before)
      await pass(100)
      expect(last()).toMatch(topic)
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      talk.line({ over: 'silence' })
      await until(at(14, 10, 19))
      expect(devices.clips).toHaveLength(before + 1)
      expect(await say(ask)).toMatch(topic)
      expect(devices.sends).toEqual([])
    })

    it.each([
      ['Remind me ten minutes before the deadline.', 'What time will you remind me?'],
      ['Nhắc tôi trước hạn 10 phút nhé.', 'Mấy giờ nhắc lại?'],
    ] as const)('confirms the exact time before a deadline for %s', async (words, ask) => {
      const d = await askMail(at(16, 27, 42), at(17, 0))
      expect(await say(words)).toMatch(/4:50|16:50|4 giờ 50/)
      expect(decisions.get(d.id)?.until).toBe(new Date(at(16, 50)).toISOString())
      expect(await say(ask)).toMatch(/4:50|16:50|4 giờ 50/)
      talk.line({ over: 'silence' })
      const before = devices.clips.length
      await until(at(16, 50) - 1)
      expect(devices.clips).toHaveLength(before)
      await pass(100)
      expect(devices.clips.at(-1)?.about).toBe(d.id)
      expect(devices.sends).toEqual([])
    })

    it.each(['Remind me at two.', 'Nhắc lại lúc 2 giờ chiều nhé.'])('does not repeat a reminder after a decision was answered for %s', async (words) => {
      const d = await askMail(at(10, 34, 22))
      await say(words)
      expect(decisions.get(d.id)?.how).toBe('later')
      talk.line({ over: 'silence' })
      decisions.close(d.id, 'typed', { call: 0, words: 'Yes' })
      const before = devices.clips.length
      await until(at(14, 1))
      expect(devices.clips).toHaveLength(before)
    })

    it('says when it will ask again even when all they said was "remind me"', async () => {
      const d = await askMail(at(10, 34, 22))
      expect(await say('Remind me.')).toMatch(/today at 11:34|in an hour/i)
      expect(decisions.get(d.id)?.how).toBe('later')
    })

    it('asks for a time if there is no deadline to count from', async () => {
      const d = await askMail(at(16, 27, 42))
      expect(await say('Remind me ten minutes before the deadline.')).toBe('What time should I remind you?')
      expect(decisions.get(d.id)?.how).toBeUndefined()
      expect(devices.sends).toEqual([])
    })

    it('asks at two and knows what it promised ten minutes later', async () => {
      const d = await askMail(at(10, 34, 22))
      await until(at(10, 34, 26))
      expect(await say('Remind me after lunch, around two.')).toBe('I will ask you today at 2.')
      talk.line({ over: 'silence' })
      reader.is = { ...reader.is, there: false, lastWord: new Date(Date.now()).toISOString() }
      await until(at(14, 0) - 1)
      expect(decisions.open()).toEqual([])
      const before = devices.clips.length
      await pass(100)
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      expect(devices.clips.slice(before).map((clip) => clip.text)).toContainEqual(expect.stringMatching(/newsletter subject|subject line/i))
      talk.line({ over: 'silence' })
      await until(at(14, 10, 19))
      const reply = await say('Weren’t you going to ask me something at two?')
      expect(reply).toMatch(/subject|newsletter/i)
      expect(reply).toMatch(/two|2|14:00/i)
      expect(devices.sends).toEqual([])
    })

    it('confirms ten minutes before the deadline and knows the time on a question back', async () => {
      const d = await askMail(at(16, 27, 42), at(17, 0))
      await until(at(16, 27, 49))
      expect(await say("Don't send anything. Just remind me ten minutes before the deadline.")).toMatch(/4:50|16:50|ten to five/)
      expect(decisions.get(d.id)?.until).toBe(new Date(at(16, 50)).toISOString())
      await until(at(16, 27, 56))
      expect(await say('What time will you remind me?')).toMatch(/4:50|16:50|ten to five/)
      expect(devices.sends).toEqual([])
    })
  })

  it('tapped shut, is begun anew at the time they had said in it, and not again for ten minutes where they tap that one shut', async () => {
    const [phone] = await there('Phone prices')
    talk.line({ touch: 'next', decision: phone!.id }); await pass(50)
    await say('Ask me again in three minutes.')
    expect(decisions.get(phone!.id)!.how).toBe('later')
    talk.line({ over: 'tap' })
    const from = devices.clips.length
    await pass(2.5 * 60_000)
    expect(devices.clips).toHaveLength(from)
    await pass(2 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(from)
    talk.line({ over: 'tap' })
    const then = devices.clips.length
    await pass(9 * 60_000)
    expect(devices.clips).toHaveLength(then)
  })

  it.each([['before', 1], ['after', 10]] as const)('tapped shut at another computer %s a talk ended by itself here, and heard of late: Chief begins none for %d minutes', async (when, minutes) => {
    const [phone] = await there('Phone prices')
    const here = new Book(dir), other = new Book(folder('bbbbbbbb')), over = { t: '', heard: '', said: '', over: true, by: 'tap' }
    const taps = (): void => { other.write('talk', { ...over, t: new Date().toISOString() }) }
    if (when === 'before') { taps(); await pass(60_000) }
    talk.line({ touch: 'next', decision: phone!.id }); await pass(50)
    talk.line({ over: 'silence' })
    if (when === 'after') { await pass(1_000); taps() }
    other.readOn(); here.readOn(); const had = here.have(); here.take(other.after(had, 1e6).lines, had)
    talk.shared()
    const from = devices.clips.length
    waits('Button edges'); talk.changed()
    await pass((minutes - 1) * 60_000 + 30_000)
    expect(devices.clips).toHaveLength(from)
    await pass(2 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(from)
  })

  it('goes on after Chief started again: what was asked comes once more, and a yes is to that', async () => {
    const [phone, button] = await there('Phone prices', 'Button edges')
    talk.line({ touch: 'talk' })
    await say("what's waiting?")
    expect(await say('all of them')).toBe(phone.spoken)
    talk.line({ over: 'elsewhere' })
    await talk.close()
    await start()
    talk.line({ touch: 'talk' })
    expect(await say('yes')).toBe(phone.spoken)
    expect(devices.sends).toEqual([])
    const said = await say('yes')
    expect(devices.sends).toMatchObject([{ agentId: phone.agent, text: expect.stringMatching(/^Yes, do it\n/) }])
    // What they had picked comes there too.
    expect(said).toContain(button.spoken)
  })

  it('is what was said last, at whichever computer, however far apart their clocks are: a yes is never to the question before it', async () => {
    const [phone, button] = await there('Phone prices', 'Button edges')
    const late = () => Date.now() - 5 * 60_000, here = new Book(dir), other = new Book(folder('bbbbbbbb'), late)
    const give = (from: Book, to: Book): void => { from.readOn(); to.readOn(); const had = to.have(); to.take(from.after(had, 1e6).lines, had) }
    const session: Session = { ask: async () => ({ text: '', tokens: 1, run: { out: '', ms: 1 } }), close: async () => {} }
    // Here they are asked of the button.
    talk.line({ touch: 'next', decision: button.id })
    await pass(50)
    talk.line({ over: 'silence' })
    // Then, at a computer whose clock is five minutes behind, of the phone.
    give(here, other)
    const laptop = new FakeDevices()
    const second = openTalk({ book: other, now: late, reader, decisions, notes: await openNotes({ book: other, log: () => {} }), delivery: openDelivery({ reader, decisions, devices: laptop }), devices: laptop, session, log: () => {} })
    await pass(60_000)
    second.line({ touch: 'next', decision: phone.id })
    await pass(50)
    expect(laptop.clips.at(-1)?.text).toBe('Phone prices: Shall we take them?')
    second.line({ over: 'elsewhere' })
    give(other, here)
    talk.shared()
    talk.line({ touch: 'talk' })
    await say('yes')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([phone.agent])
    await second.close()
  })
})

describe('"leave it", to a question that offers just that', () => {
  it.each<[string, string[], string, string]>([
    ['Fix it, or leave it?', ['Fix it', 'Leave it'], 'just leave it', 'leave'], ['Fix it, or leave it?', ['Fix it', 'Leave it'], 'no, leave it', 'leave'], ['Fix it now, or skip it?', ['Fix it now', 'Skip it'], 'not worth it, skip it', 'skip'], ['Fix it now, or skip it?', ['Fix it now', 'Skip it'], 'yes, skip it', 'skip'],
    ['Should I skip it?', ['Yes, skip it', 'No, fix it'], 'skip it', 'skip'], ['Sửa hay bỏ qua?', ['Sửa', 'Bỏ qua'], 'thôi bỏ qua đi', 'bỏ qua'],
  ])('is the answer, or is asked back, and never only kept in the list: "%s" %j, "%s"', async (question, options, words, chosen) => {
    await talk.close()
    const d = waits('Old import', { question, options, spoken: `The old import is broken. ${question}` })
    await start()
    talk.line({ touch: 'next', decision: d.id })
    await pass(50)
    const text = await say(words)
    if (devices.sends.length) expect(devices.sends[0].text.split('\n')[0].toLowerCase()).toContain(chosen)
    else expect(text).toMatch(/\?$/)
  })
  it('and where nobody offered it, it stays in the list', async () => {
    const [prices] = await there('Phone prices')
    talk.line({ touch: 'next', decision: prices.id })
    await pass(50)
    expect(await say("Hm, hard to say. Skip that one for now.")).toContain('stays on your list')
    expect([devices.sends.length, decisions.get(prices.id)!.how]).toEqual([0, undefined])
  })
})

// "The pinwheel, then." was made out as "The pinwheel. Then": the microphone stayed open 15 seconds for more, and the talk ended with their choice lost (2027-01-01).
describe('a choice, and a last word that was set apart from it', () => {
  const puts = async (): Promise<Decision> => { const sign = waits('Kite sign', { options: ['A pinwheel', 'A sunburst'], spoken: 'The kite festival sign needs a symbol. A pinwheel, or a sunburst?' }); await pass(50); talk.line({ touch: 'next', decision: sign.id }); await pass(50); return sign }
  const LOOSE = ['Then', 'Then.', 'Please', 'So', 'Okay.', 'Thanks.']
  it.each(LOOSE)('"The pinwheel. %s" is the choice, and goes', async (last) => {
    await puts(); await breaksOff(`The pinwheel. ${last}`); await pass(6_000)
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/pinwheel/i) }])
  })
  it.each(['The pinwheel. And', 'The pinwheel. And the', 'The pinwheel. Because I'])('"%s", and nothing more came: it is answered as it stands', async (words) => {
    await puts(); const from = devices.clips.length
    await breaksOff(words); await pass(6_000)
    expect(devices.sends.length + devices.clips.slice(from).filter(({ text }) => text !== '').length).toBeGreaterThan(0)
  })
  it('"The first one. Then" is one too', async () => {
    await puts(); await breaksOff('The first one. Then'); await pass(6_000)
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/pinwheel/i) }])
  })
  it('"The pinwheel. Or" is not sure of it: they are asked for the rest', async () => {
    await puts(); expect(await breaksOff('The pinwheel. Or')).toMatch(/Or… what\?/i); expect(devices.sends).toEqual([])
  })
  it('and who was told that it takes a moment is answered, though it was half a sentence', async () => {
    await talk.close(); reads = async () => { await new Promise((done) => setTimeout(done, 9_000)); return undefined }; await start()
    await puts(); const from = devices.clips.length
    await breaksOff('I thought that Site and the'); await pass(20_000);
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/^(?:One moment|Just a second|Let me)[^.]*\. \S/)
  })
  it.each(['The pinwheel. Let me think', 'Let me think. The'])('"%s" wants time, and is left that', async (words) => {
    await puts(); await breaksOff(words); await pass(3_000)
    expect(devices.sends).toEqual([])
  })
})

describe('half a sentence, and what they say after it', () => {
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
  beforeEach(() => { talk.line({ touch: 'talk' }) })
  it.each(['tell Shop to stop until tomorrow', 'ask Shop to stop until tomorrow'])('an order of its own is no rest of it: "tell Docs to" ... "%s"', async (next) => {
    await breaksOff('tell Docs to')
    await say(next)
    expect(sent()).toEqual([expect.stringMatching(/^Shop: stop until tomorrow/i)])
  })
  it.each(['hello yes this is Robert', 'how is Site', 'who took my coffee'])('nor is a question, or the room: "tell Docs to" ... "%s"', async (next) => {
    await breaksOff('tell Docs to')
    await say(next)
    expect(sent()).toEqual([])
  })
  it('its rest goes with their yes, as it was put together from two recordings', async () => {
    await breaksOff('tell Docs to')
    expect(await say('stop until tomorrow')).toMatch(/Docs.*\?$/)
    expect(sent()).toEqual([])
    await say('yes')
    expect(sent()).toEqual([expect.stringMatching(/^Docs: stop until tomorrow/i)])
  })
  it.each([['Let me go through Docs, Site and Shop.', 'Tell the first two to stop until tomorrow.', 'What about them?'], ['Docs, Site and Shop are next on my list.', 'Tell the first two to stop until tomorrow.', 'What about them?'], ['Giờ bàn về Docs, Site với Shop đi.', 'Bảo hai đứa đầu dừng tới mai đi.', 'Ba agent đó sao?']])('"%s" is no half, though the pause read as one: it is answered, and "%s" is known to be for two', async (about, order, answer) => {
    mind = async () => `<say>${answer}</say>`
    expect(await breaksOff(about)).toBe(answer)
    mind = async () => { const turn = talk.turn()!; await delivery.tell(turn, { agents: ['Docs', 'Site'], message: 'Stop until tomorrow.', words: turn.heard }); return '<say></say>' }
    await say(order)
    expect(sent()).toEqual([expect.stringMatching(/^Docs: Stop/), expect.stringMatching(/^Site: Stop/)])
  })
  it.each(['Let me look at what Docs did first.', 'I wonder if Docs should have waited.', 'I am still thinking about Docs and'])('"%s" is left as it is, as before', async (words) => {
    const from = devices.clips.length; mind = async () => '<say>What about it?</say>'
    halves.add(words); talk.line({ perhaps: { id: `v${voices + 1}`, text: words } }); await pass(5)
    talk.line({ heard: { id: `v${++voices}`, text: words } }); await pass(200)
    expect(devices.clips.length).toBe(from)
  })
  it('and it is forgotten with the next thing they say, also where Chief had thought about that at a pause', async () => {
    await breaksOff('tell Docs to')
    talk.line({ perhaps: { id: 'p', text: 'how is Site' } })
    await pass(50)
    talk.line({ heard: { id: 'p', text: 'how is Site' } })
    await pass(100)
    await say('stop until tomorrow')
    expect(sent()).toEqual([])
  })
})

/** Somebody busy, in a loud room. A minute had been two hours, "come back in so many minutes" an order that was "not sent yet", and
 *  whatever was said after that, by anyone, the rest of that order (2026-12-29). */
describe('later, and when', () => {
  const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString()
  it.each([
    ["Busy now. A minute later, later please.", 5], ['Busy. Five minutes.', 5], ['Not now, ten minutes.', 10], ['Not now. Come back to me in in five minutes.', 5], ['Get back to me in twenty minutes.', 20],
    ["I'm busy, come back in ten minutes", 10], ['Five minutes later.', 5], ['Để sau, mười phút nữa', 10],
  ] as const)('to "Got a minute?", "%s": when is said back, and it is there again then, by itself', async (words, minutes) => {
    mind = () => '<say>[calm] It waits until seven.</say>'
    waits('Phone prices')
    await pass(20_100)
    expect(await say(words)).toMatch(new RegExp(`(?:in ${minutes} minutes|${minutes} phút nữa)`))
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect(asked).toEqual([])
    talk.line({ over: 'end' })
    await pass(minutes * 60_000 - 5_000)
    expect(devices.clips).toHaveLength(2)
    await pass(10_000)
    expect(last()).toMatch(/Want to hear the question\?$|Nghe câu hỏi nhé\?$/)
  })

  it.each(['Come back to me in five minutes.', 'Not now. Ask me again in in five minutes.', 'Make it five minutes.', 'No, five minutes.', 'In five minutes.', 'Get back to meat. Five minutes.', 'Năm phút nữa.'])('"%s", of what was just put off: it is the same one, then', async (words) => {
    mind = () => '<say>[calm] Sure, I will check back in five minutes.</say>'
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id })
    await pass(50)
    expect(await say('later')).toBe("I'll ask again in an hour.")
    expect(await say(words)).toMatch(/in 5 minutes|5 phút nữa/)
    expect(decisions.get(d!.id)).toMatchObject({ how: 'later' })
    expect(Math.abs(Date.parse(decisions.get(d!.id)!.until!) - Date.parse(inMinutes(5)))).toBeLessThan(2_000)
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('nothing is before them, and one waits: it is brought then, and named', async () => {
    const [d] = await there('Phone prices')
    talk.line({ touch: 'talk' })
    expect(await say('Come back to me in five minutes.')).toMatch(/phone prices in 5 minutes/)
    expect(decisions.get(d!.id)).toMatchObject({ how: 'later' })
    talk.line({ over: 'end' })
    await pass(5 * 60_000 + 25_000)
    expect(last()).toMatch(/phone prices/i)
  })

  it('and nothing waits: that is said, and is no order that was not sent', async () => {
    mind = () => '<say>[calm] Sure, I will check back in five minutes.</say>'
    talk.line({ touch: 'talk' })
    expect(await say('Come back to me in five minutes.')).toBe('Nothing needs you right now. I speak up when something does.')
    expect(asked).toEqual([])
  })

  it('"Say it once more?" is asked of an order once: no "Okay" to it, and nothing that the room says then, is the rest of the order', async () => {
    mind = () => '<say>[calm] Okay.</say>'
    await there('Beta')
    talk.line({ touch: 'talk' })
    const order = 'get them to hurry up with the pictures'
    expect(await say(order)).toBe(`I didn't send "${order.replace(/[.!]+$/, '')}". Could you say the whole message again?`)
    for (const words of ['Okay.', 'Yeah.', 'That one now.', 'She is on the phone.', 'No.', 'Hey, whose coffee is this.', 'Okay.']) {
      const from = devices.clips.length
      await say(words)
      expect(devices.clips.slice(from).map((one) => one.text).join(' '), words).not.toMatch(/once more|not sent/)
    }
    expect(devices.sends).toEqual([])
    // The whole of it, said again, is an order like the first.
    expect(await say(order)).toMatch(/didn't send/)
  })

  it('what is no order, and nothing that Chief can do, is not "not sent"', async () => {
    mind = () => '<say>[cheerful] Sure, I will do that.</say>'
    talk.line({ touch: 'talk' })
    expect(await say('chief, book me a table for tonight')).toBe('I cannot do that yet.')
  })
})

// "Hold on." "I'm here when you're ready." "Yes.": nothing at all was said to that, however long they had taken, and "do it" got "Take your time" (2026-12-30).
describe('they wanted a moment, and are back', () => {
  const ASKS = 'Shall we take them?'
  const after = async (words: string): Promise<Decision> => {
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say(words)).toMatch(/^(?:I'm here when you're ready|Take your time, I'm here|I'll ask again in |Cứ )/)
    return d!
  }
  it.each(['Hold on.', 'Give me a minute.', "I'm on a call.", 'Let me think about it.'].flatMap((words) => ["I'm back.", 'Ready.', "Okay, I'm ready.", 'Go ahead.', 'So, what was it?', 'What was the question?'].map((back) => [words, back])))('"%s" "%s": it is put to them again at once, and their yes to that goes', async (words, back) => {
    const d = await after(words!)
    await pass(1_000)
    expect(await say(back!)).toContain(ASKS)
    expect([asked, devices.sends]).toEqual([[], []])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it.each(['Okay.', 'Yes.', 'Alright.', 'Yeah, okay.', 'Được.'])('"%s" right behind Chief\'s words is to those, and after a while it is that they are back', async (words) => {
    const d = await after('Hold on.')
    await pass(1_000)
    expect(await say(words)).toBe('')
    await pass(9_000)
    expect(await say(words)).toContain(ASKS)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it.each([['No, leave it.', 1], ['Yes, do it.', 0], ['Do it.', 0], ['No.', 1]])('"%s" is the answer, and goes', async (words, call) => {
    for (const first of ['Hold on.', 'Let me think about it.']) {
      const d = await after(first)
      await pass(9_000)
      await say(words)
      expect(decisions.get(d.id), first).toMatchObject({ call, how: 'said' })
    }
  })
  it('"Leave it." may be the option of that name, or that they need longer: it is said back', async () => {
    const d = await after('Let me think about it.')
    await pass(9_000)
    expect(await say('Leave it.')).toBe('Beta: leave it, to Site?')
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 1, how: 'said' })
  })
  it.each(['Hold it for me.', 'Keep it for now.', 'I need a bit longer.'])('"%s" is that they want more time', async (words) => {
    const d = await after('Let me think about it.')
    await pass(9_000)
    expect(await say(words)).toBe("Take your time, I'm here.")
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
  it('"huh?" right behind Chief\'s words has those once more', async () => {
    await after('Hold on.')
    await pass(1_000)
    expect(await say('Huh?')).toBe("I'm here when you're ready.")
  })
  it.each([['What was it?', ASKS], ['So what was the question?', ASKS], ['What did you ask?', ASKS], ['Nãy hỏi gì vậy?', 'Lấy luôn không?']])('"Later." "%s" is of what they had put off, and may be answered then', async (words, asks) => {
    mind = (text) => (/At most ten words/.test(text) ? '<say>[curious] Lấy luôn không?</say>' : '<say>[calm] It is fine.</say>')
    const d = await after('Later.')
    expect(await say(words)).toContain(asks)
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it('and "okay" to an answer about something else is no sign of it', async () => {
    const d = await after('Hold on.')
    mind = () => '<say>[calm] Four came in this morning.</say>'
    expect(await say('how many orders came in?')).toBe('Four came in this morning.')
    await pass(9_000)
    expect(await say('Okay.')).toBe('')
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
})

// With half of a clip the Pro waits for the rest of it, up to 25 seconds, and takes no other.
it('what waits comes in the clip that "Sent!" has begun', async () => {
  await there('Phone prices')
  talk.line({ touch: 'talk' })
  mind = () => '<say>[calm] The phone prices wait for you.</say>'
  expect(await say('Tell Docs to use euros. What waits?')).toMatch(/^Told Docs: use euros\. .*phone prices/i)
  expect(new Set(devices.pieces.map(({ id }) => id)).size).toBe(1)
  expect(devices.pieces.at(-1)!.more ?? false).toBe(false)
})

// "Later. How many orders came in?": "I'll remind you.", and nothing of the orders (2026-12-30).
describe('an answer, and something else behind it in the same breath', () => {
  const FOUR = 'Four came in this morning.'
  const asks = async (): Promise<Decision> => {
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(2_000)
    mind = () => `<say>[calm] ${FOUR}</say>`
    return d!
  }
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
  it.each([
    ['Later. How many orders came in?', `I'll ask again in an hour. ${FOUR}`], ['Later, how many orders came in?', `I'll ask again in an hour. ${FOUR}`], ["I'm in a meeting. How many orders came in?", `I'll ask again in an hour. ${FOUR}`], ['Not now. How is Docs?', `I'll ask again in an hour. ${FOUR}`],
    ['Hold on. How many orders came in?', FOUR], ['Ask me again in an hour. How many orders came in?', `I will ask you in an hour. ${FOUR}`],
  ])('"%s": it is put off, and that is answered', async (words, said) => {
    const d = await asks()
    expect(await say(words)).toBe(said)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
  // With half of a clip the Pro waits for the rest of it, and takes no other: what waits came in one of its own.
  it.each([['Later. What waits?', /^I'll ask again in an hour\. .*phone prices/i], ['Later. What else?', /^I'll ask again in an hour\. .*phone prices/i], ['Yes. What waits?', /^(?:Sent|Told|Done|Your|They).* .*phone prices/i], ['Tell Docs to use euros. What waits?', /^Told Docs: use euros\. ./], ['Later. Did you watch the game last night?', /^I'll ask again in an hour\.$/], ['Later. Say that again?', /./]])('"%s" is all said in one clip', async (words, said) => {
    await asks()
    waits('Phone prices')
    const from = devices.pieces.length
    expect(await say(words)).toMatch(said)
    await pass(2_000)
    const pieces = devices.pieces.slice(from)
    expect(new Set(pieces.map(({ id }) => id)).size).toBe(1)
    expect(pieces.at(-1)!.more ?? false).toBe(false)
  })
  // The first of it is done by then: with all of it the model could do that once more.
  it.each([['Later. How many orders came in?', 'How many orders came in?'], ["I'm in a meeting. How many orders came in?", 'How many orders came in?'], ['Hold on. How many orders came in?', 'How many orders came in?'], ['Yes. How is Docs?', 'How is Docs?']])('of "%s" the model is asked the rest alone', async (words, rest) => {
    await asks()
    const from = asked.length
    await say(words)
    expect(asked.length).toBe(from + 1)
    expect(asked.at(-1)).toContain(`They said: "${rest}"`)
    expect(asked.at(-1)).not.toMatch(/They were just asked/)
  })
  it('and where code can do nothing with the first of it the model has it whole', async () => {
    await asks()
    await say('Maybe. How is Docs?')
    expect(asked.at(-1)).toContain('They said: "Maybe. How is Docs?"')
    expect(asked.at(-1)).toMatch(/They were just asked/)
  })
  // The one that they have just answered was asked again: "Sent! Nothing else. Only this one: print it?"
  it.each(['Do it. What else?', 'Go ahead. What else is there?', 'Yes. What else?', 'Yes. And what else?', 'Yes. Anything else?', 'Yes. What waits?'])('"%s", and nothing else waits: that is said', async (words) => {
    const d = await asks()
    const said = await say(words)
    expect(said).toMatch(/^(?:Sent to|Told|Done|It is with) .*Nothing needs you right now\.$/)
    expect(said).not.toContain('Shall we take them?')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([['Site: Yes, do it'], 'said'])
  })
  it('an order for another leaves the question before them', async () => {
    await asks()
    expect(await say('Tell Docs to use euros.')).toBe('Told Docs: use euros.')
    expect(sent()).toEqual(['Docs: Use euros.'])
    expect(await say('What else?')).toBe('Nothing else. Only this one: shall we take them?')
  })
  // The model has both: it puts off the one, and tells the other.
  it('an order behind it goes to the one it names, and to no other', async () => {
    await asks()
    expect(await say('Later. Tell Docs to use euros.')).toBe('Told Docs: use euros.')
    expect(sent()).toEqual(['Docs: Use euros.'])
  })
  it.each([['Yes. How is Docs?', 'Yes, do it'], ['Yes, how is Docs?', 'Yes, do it'], ['Yes, do it. How is Docs?', 'Yes, do it'], ['No, leave it. How is Docs?', 'No, leave it'], ['Leave it. How is Docs?', 'No, leave it']])('"%s": it goes, and that is answered', async (words, option) => {
    const d = await asks()
    expect(await say(words)).toContain(FOUR)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[`Site: ${option}`], 'said'])
  })
  it.each(['Yes. What waits?', 'Yes. What else?'])('"%s" too, and what waits comes', async (words) => {
    const d = await asks()
    waits('Phone prices')
    expect(await say(words)).toMatch(/phone prices/i)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([['Site: Yes, do it'], 'said'])
  })
  describe('and more is picked', () => {
    const picks = async (...topics: string[]): Promise<Decision[]> => {
      const all = await there(...topics)
      talk.line({ touch: 'talk' }); await pass(50)
      await say('What waits?')
      expect(await say('all of them')).toContain('phone prices')
      mind = () => `<say>[calm] ${FOUR}</say>`
      return all
    }
    it.each(['Later. How many orders came in?', 'Yes. How is Cleaner?'])('"%s": the next one comes after that answer', async (words) => {
      const [, second] = await picks('Phone prices', 'Button edge', 'Roof garden')
      expect(await say(words)).toMatch(/Four came in this morning\. Docs asks: The button edge are ready\. Shall we take them\?$/)
      await say('yes')
      expect(decisions.get(second!.id)).toMatchObject({ call: 0, how: 'said' })
    })
    it('or after their next word, where it is too much for one clip', async () => {
      const [, second] = await picks('Phone prices', 'Button edge', 'Roof garden')
      const long = `Four came in this morning, ${'and one of them is for the big blue lamp in the window, '.repeat(3)}so far.`
      mind = () => `<say>[calm] ${long}</say>`
      expect(await say('Later. How many orders came in?')).not.toMatch(/button edge/i)
      expect(await say('okay')).toContain('The button edge are ready.')
      expect(decisions.get(second!.id)!.how).toBeUndefined()
    })
    it('"Not now." is to all of it, and what they ask is answered', async () => {
      const all = await picks('Phone prices', 'Button edge', 'Roof garden')
      expect(await say('Not now. How is Cleaner?')).toBe(FOUR)
      expect(devices.clips.at(-1)).not.toHaveProperty('ends')
      await say('yes')
      expect([sent(), all.map(({ id }) => decisions.get(id)!.how)]).toEqual([[], [undefined, undefined, undefined]])
    })
    it('the answer to the second, right behind "Sent!", with something else after it', async () => {
      const [first, second] = await picks('Phone prices', 'Button edge')
      expect(await say('yes')).toMatch(/The button edge are ready\. Shall we take them\?$/)
      expect(await say('Later. How many orders came in?')).toMatch(/^I'll ask again in an hour\. Four came in this morning\./)
      expect([first, second].map((d) => decisions.get(d!.id)!.how)).toEqual(['said', 'later'])
    })
  })
  it('after "Hold on. How many orders came in?" the question is theirs to come back to', async () => {
    const d = await asks()
    expect(await say('Hold on. How many orders came in?')).toBe(FOUR)
    await pass(6_000)
    expect(await say("Okay, I'm back.")).toContain('Shall we take them?')
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  // What comes after it holds it back, is of the same thing or its agent, doubts it, or was said to somebody in the room, as the yes may have been.
  it.each([
    'Yes. Wait, how is Docs?', 'Yes, but how is Docs?', 'Yes. Really?', 'Yes. Is it ready?', 'Yes. Are you sure?', 'Yes. Why?', 'Yes. What does it cost?', 'Yes. Can we take them back later?', 'Yes. How is Site?', 'Yes. Tell Site to stop.', 'Yes. Should we cancel the project?', 'Yes. What should I decide?',
    'Yes. Do you want noodles or rice today?', 'Yes. What do you need?', 'Yes. Did you watch the game last night?', "Yes. What's up?", 'Yes. Who took my coffee?', 'Yes. How many orders came in?', 'Okay. How is Docs?', 'No, what waits?', 'No. How is Docs?',
  ])('"%s" sends no answer by code', async (words) => {
    await asks()
    await say(words)
    expect(sent().filter((one) => /Yes, do it|No, leave it/.test(one))).toEqual([])
  })
})

// "Later.", and at once a question. What is known for sure at a pause is told at once, and the "Later." before it was made out only then: it cut off the
// question, and that got no answer (chiefTalk.e2e.ts, 2026-12-30).
describe('two things in a row, the second made out before the first', () => {
  const FOUR = 'Four came in this morning.', ORDERS = 'How many orders came in?'
  const both = async (first: string, second: string, between = 400, thinks = 3_000): Promise<{ d: Decision; said: string[]; last?: string }> => {
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(2_000)
    mind = () => new Promise((done) => { setTimeout(() => { done(`<say>[calm] ${FOUR}</say>`) }, thinks) })
    const from = devices.clips.length
    talk.line({ heard: { id: 'second', text: second, ms: 0 } })
    await pass(between)
    talk.line({ heard: { id: 'first', text: first, ms: between + 300 } })
    await pass(12_000)
    return { d: d!, said: devices.clips.slice(from).map(({ text }) => text), last: devices.clips.at(-1)!.answers }
  }
  it.each([['Later.', 'later', "I'll ask again in an hour."], ['Yes.', 'said', 'Sent!'], ['Hmm.', undefined, ''], ['Right here on the table.', undefined, '']] as const)('"%s", and the question it cut off: both are answered', async (first, how, also) => {
    const { d, said, last: answers } = await both(first, ORDERS)
    expect(said.join(' ')).toContain(FOUR)
    if (also) expect(said.join(' ')).toMatch(/I'll ask again|Sent|Told|Done|way|have it/)
    expect(decisions.get(d.id)!.how).toBe(how)
    expect(answers).toBe('first')
  })
  it('also where its answer had begun, and was cut off', async () => {
    const { said } = await both('Later.', ORDERS, 300, 10)
    expect(said.at(-1)).toBe(`I'll ask again in an hour. ${FOUR}`)
  })
  // What was known at the pause is told at once, and all of the recording a moment later, where that says something else: it takes the place of the first.
  it.each([
    ['How many orders came in', 'How many orders came in today?', 600, 600], ['How many orders came in', 'How many orders came in today?', 600, 640], ['What is the shop', 'What is the shop doing now?', 300, 290], ['Is the page', 'Is the paint dry?', 400, 420],
  ])('"%s", and then "%s" of the same recording: only that is answered', async (first, whole, after, ms) => {
    await there('Beta')
    talk.line({ touch: 'talk' }); await pass(50)
    mind = () => new Promise((done) => { setTimeout(() => { done(`<say>[calm] ${FOUR}</say>`) }, 3_000) })
    talk.line({ heard: { id: 'known', text: first, ms: 0 } })
    await pass(after)
    talk.line({ heard: { id: 'whole', text: whole, ms } })
    await pass(6_000)
    expect(asked.at(-1)).toContain(`They said: "${whole}"`)
    expect(asked.at(-1)).not.toContain(`${whole} ${first}`)
    expect([last(), devices.clips.at(-1)!.answers]).toEqual([FOUR, 'whole'])
  })
  it('an order that went is not sent again', async () => {
    const { said } = await both('Later.', 'Tell Docs to use euros.')
    expect(said[0]).toBe('Told Docs: use euros.')
    expect(devices.sends).toHaveLength(1)
  })
  it('and in the order they were said each is heard by itself', async () => {
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(2_000)
    mind = () => `<say>[calm] ${FOUR}</say>`
    talk.line({ heard: { id: 'first', text: 'Later.', ms: 300 } })
    await pass(400)
    talk.line({ heard: { id: 'second', text: ORDERS, ms: 0 } })
    await pass(4_000)
    expect(last()).toBe(FOUR)
    expect(devices.clips.at(-1)!.answers).toBe('second')
    expect(decisions.get(d!.id)!.how).toBe('later')
  })
})

// "Yes.", and a second later "How many orders came in?": the yes was with nobody, and what it was to waited on (chiefTalk.e2e.ts on a busy Mac, 2026-12-31).
describe('what they say while Chief still thinks about what they said a moment before', () => {
  const FOUR = 'Four came in this morning.', ORDERS = 'How many orders came in?', YESES = ['Yeah, let us take them then.', 'Yes, I think that is right.', 'Sure, that sounds good to me.', 'Yes, please do that one.'], YES = YESES[0]!
  /** They say all of [words], one a second, and each is still thought about as the next one comes. [odds]: how surely each is for Chief. */
  const inARow = async (words: string[], odds?: Record<string, number>): Promise<{ d: Decision; said: string }> => {
    if (odds) whom = async (its) => { await new Promise((done) => { setTimeout(done, 200) }); return odds[its!.heard] ?? 6 }
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(2_000)
    thinksMs = 2_000
    mind = async (text) => {
      const yes = YESES.find((one) => text.includes(one))
      if (yes) await delivery.decide(talk.turn() as Parameters<Delivery['decide']>[0], { decision: d!.id, option: d!.options[0], words: yes, clear: true })
      return `<say>[calm] ${FOUR}</say>`
    }
    const from = devices.clips.length
    for (const [n, text] of words.entries()) { talk.line({ heard: { id: `row${n}`, text, ms: 100 } }); await pass(1_000) }
    await pass(15_000)
    return { d: d!, said: devices.clips.slice(from).map(({ text }) => text).join(' ') }
  }
  const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)

  it('a yes, and a question behind it: the yes goes once, and the question is answered', async () => {
    const { d, said } = await inARow([YES, ORDERS])
    expect(sent()).toHaveLength(1)
    expect(decisions.get(d.id)!.how).toBe('said')
    expect(said).toContain(FOUR)
  })
  // Their other computers are asked first whether they have answered it there, and what they go on to say calls it off until then.
  it('a yes that was on its way, and not gone yet: it goes once, and the question is answered', async () => {
    const takes = devices.take.bind(devices)
    devices.take = async (id) => { await new Promise((done) => { setTimeout(done, 1_500) }); return await takes(id) }
    const { d, said } = await inARow(['Yes.', ORDERS])
    expect(sent()).toHaveLength(1)
    expect(decisions.get(d.id)!.how).toBe('said')
    expect(said).toContain(FOUR)
  })
  // As where it is all they say, and where both are in one breath.
  it.each(YESES.slice(1))('"%s", and a question behind it: that yes is read back, and not lost', async (yes) => {
    const { d, said } = await inARow([yes, ORDERS])
    expect(said).toBe('Beta: do it, to Site?')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  // The same the other way round: it is to what Chief had asked, which "Let me look." has not taken away (reviewSlow.spec.ts T3 on a busy Mac, 2026-12-31).
  it.each([['Yes.', 0], ['Go ahead.', 0], ['Yes, do it.', 0], ['Do it.', 0]])('a question, and "%s" behind it: that is the answer to what Chief had asked, and the question is answered too', async (words, option) => {
    for (const question of ['Is it tested?', ORDERS]) {
      const { d, said } = await inARow([question, words]), its = decisions.get(d.id)!
      expect([question, sent().length, its.how, its.call]).toEqual([question, 1, 'said', option])
      expect(said).toContain(FOUR)
      expect(asked.at(-1)).toContain(question)
      devices.sends.length = 0
    }
  })
  it.each(['Okay.', 'Thanks.', 'Yes, but not today.'])('a question, and "%s" behind it: nothing goes, and what Chief had asked is still open', async (words) => {
    const { d } = await inARow([ORDERS, words])
    expect([sent(), decisions.open().map(({ id }) => id)]).toEqual([[], [d.id]])
  })
  it('an order, and a question behind it: the order goes once, and the model has both', async () => {
    const { said } = await inARow(['Tell Docs to use euros.', ORDERS])
    expect(sent()).toEqual([expect.stringMatching(/^Docs: Use euros/i)])
    expect(said + asked.join()).toContain(ORDERS)
  })
  it('three in a row stay three', async () => {
    await inARow(['What is Site doing?', 'What is Shop doing?', ORDERS])
    expect(asked.at(-1)).toContain('They said: "What is Site doing? What is Shop doing? How many orders came in?"')
  })
  it.each(['No, leave it.', "No, don't.", 'Never mind.', 'Wait, stop.', 'Stop.', 'Hold on.', "Don't do that.", 'Khoan, dừng lại.', 'Thôi, khỏi.'])('an order, and "%s": it reaches nobody, and what Chief had asked before that is still open', async (words) => {
    const { d } = await inARow(['Tell Docs to wait.', words])
    expect(sent()).toEqual([])
    expect(decisions.open().map(({ id }) => id)).toEqual([d.id])
  })
  it.each(['No, wait.', "No, don't."])('a yes, and "%s": nobody has a yes', async (words) => {
    const { d } = await inARow([YES, words])
    expect(sent().filter((one) => /yes|do it/i.test(one))).toEqual([])
    expect(decisions.get(d.id)!.call).not.toBe(d.yes ?? 0)
  })
  it('what somebody else in the room says behind it takes nothing from it', async () => {
    const { said } = await inARow(['What is Site doing?', 'she took the train to work'], { 'she took the train to work': -8 })
    expect(said).toContain(FOUR)
    expect(asked.at(-1)).toContain('They said: "What is Site doing?"')
    expect(asked.at(-1)).not.toContain('train')
  })
  it('nor does somebody else say it for them: what was the room\'s is no part of theirs', async () => {
    await inARow(['she took the train to work', ORDERS], { 'she took the train to work': -8 })
    expect(asked.at(-1)).toContain(`They said: "${ORDERS}"`)
  })
  it.each(['Mhm.', 'uh', ''])('nor does a sound, or what is not made out: "%s"', async (words) => {
    const { said } = await inARow(['What is Site doing?', words])
    expect(said).toBe(FOUR)
  })
})

// Two wait. They say yes to the first, and hear "Sent! …" and the second in one clip. "Not yet." asked whether to tell the first to wait, and a
// yes to that went to the wrong agent, while the question they had said no to stayed open (chiefTalk.e2e.ts, 2026-12-29).
describe('what only holds back, right after "Sent!" and the next question in one clip, is to that question', () => {
  const next = async (): Promise<Decision> => {
    // Chief begins, as after a plug: what waits is gone through one after another.
    const all = [waits('Doors'), waits('Lamps')]
    await pass(21_000)
    await say('Yes, both.')
    expect(last()).toMatch(/Shall we take them\?$/)
    expect(await say('Yes.')).toMatch(/^(?:Okay\. )?(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.) .*Shall we take them\?$/)
    expect(devices.sends.map((one) => reader.agent(one.agentId)!.name)).toEqual(['Site'])
    return all[1]!
  }
  it.each(['Not yet.', 'No, not yet.', 'Oh, not yet.', "Don't.", "Don't do it.", 'Hold off.', 'Chưa.', 'No.'])('"%s" is its no', async (words) => {
    const lamps = await next(), said = await say(words)
    expect(said).not.toMatch(/Site/)
    // At once, or once it is said back.
    if (said.endsWith('?')) expect(said).toMatch(/Docs|leave it/i)
    else expect(decisions.get(lamps.id)).toMatchObject({ call: 1, how: 'said' })
    expect(devices.sends.filter((one) => one.agentId === agents[0]!.id)).toHaveLength(1)
  })
  it.each([
    'Wait with that.', 'Wait with it.', 'Wait with that for now.', 'Hold that.', 'Hold it.', 'Hold off on that.', "I'd wait.", "I'd wait with that.", 'Wait until Monday.', 'Not just yet.', "Don't do that.", "Don't do it yet.", 'Wait, not yet.', "No, don't.", "No, please don't.",
  ])('"%s" goes to its agent as they said it, and to no other', async (words) => {
    const lamps = await next()
    await say(words)
    expect(devices.sends.slice(1).map((one) => [reader.agent(one.agentId)!.name, one.text.split('\n')[0]])).toEqual([['Docs', words]])
    expect(decisions.get(lamps.id)).toMatchObject({ how: 'said' })
    // Nor is that the option that does it.
    expect(decisions.get(lamps.id)!.call).not.toBe(0)
  })
  it.each(['Not today.', 'Not right now.', 'Better wait.', "Don't take them yet.", 'Khoan.', 'Khoan đã.', 'Chưa đâu.', 'Chưa vội.', 'Từ từ đã.', 'Đợi đã.', 'Đừng làm vội.'])('"%s" is not asked of the one before, and nothing goes to that one', async (words) => {
    await next()
    expect(await say(words)).not.toMatch(/Site/)
    // Nor does a yes to whatever Chief said to it.
    await say('Yes.')
    expect(devices.sends.filter((one) => one.agentId === agents[0]!.id)).toHaveLength(1)
  })
  it.each(['No wait.', 'Oh no.', 'Wait, no.'])('"%s" is no answer to it, and takes nothing back: Chief listens for what comes, and it is still before them', async (words) => {
    const lamps = await next()
    expect(await say(words)).toBe('')
    expect([devices.sends.length, decisions.get(lamps.id)!.how]).toEqual([1, undefined])
    await say('Yes.')
    expect(decisions.get(lamps.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it.each(['Cancel that.', 'Undo that.', 'I changed my mind.', 'Never mind.', "Don't send it.", 'Đổi ý rồi.'])('"%s" is still for what was just sent: with the next question said behind that, they are asked, by its name', async (words) => {
    await next()
    expect(await say(words)).toMatch(/^(?:Stop Site|Dừng Site nhé)\?$/)
    expect(devices.sends).toHaveLength(1)
    await say('Yes.')
    expect(devices.sends.slice(1)).toMatchObject([{ agentId: agents[0]!.id, text: expect.stringMatching(/^(?:Please stop that|Dừng việc vừa rồi)/) }])
  })
  it.each(['Wait until Monday.', 'Not today.', 'Not right now.', 'Not yet.', 'Hold off until Monday.'])('but after an order of theirs that went in between, "%s" sends nothing, and answers nothing', async (words) => {
    const [d] = await there('Doors'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say('tell Mail to print the menus')
    expect(devices.sends).toHaveLength(1)
    expect(await say(words)).toMatch(/\?$/)
    expect([devices.sends.length, decisions.get(d!.id)!.how]).toEqual([1, undefined])
  })
  it('and with nothing asked since, "not yet" sends nothing, and they are asked by its name', async () => {
    await there('Doors'); talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(50); await say('Yes.')
    expect(await say('Not yet.')).toBe('Stop Site?')
    expect(devices.sends).toHaveLength(1)
  })
})

// "Tell them the date?" Something nobody could follow. "Say that once more?" "Never mind.": that was taken for the question, and its agent was told
// that it is not needed any more. "Don't." "Okay." "Yes.": and the painters were told the date (chiefWalk.e2e.ts, seed 214, 2026-12-29).
describe('what Chief asked last is what they turn down, and the question before it hears nothing', () => {
  const asks = async (): Promise<Decision> => { const [d] = await there('Doors'); talk.line({ touch: 'next', decision: d!.id }); await pass(50); return d! }
  const AGAIN = /The doors are ready\. Shall we take them\?$|Shall we take them\?$/
  const NOES = ['No.', "Don't.", 'Nope.', 'Never mind.', 'No, never mind.', 'Oh, never mind.', 'Forget it.', "Doesn't matter.", 'It was nothing.', 'Không.', 'Bỏ đi.', 'Leave that.', "Don't bother.", 'Skip it.']
  describe('"Say it once more?"', () => {
    const unclear = async (): Promise<Decision> => {
      const d = await asks()
      mind = () => "<say>[calm] I've told them.</say>"
      expect(await say('yes for the US first')).toBe(`I didn't send "yes for the US first". Could you say the whole message again?`)
      return d
    }
    it.each(NOES)('"%s": nothing is sent for it, and nothing is over', async (no) => {
      const d = await unclear()
      expect(await say(no)).toMatch(/^(?:Noted|Ghi nhận rồi)\.?$/)
      expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
    })
    it.each(['No.', "Don't.", 'Never mind.', 'Leave that.'].flatMap((no) => ['Yes.', 'Do it.', 'Go ahead.', 'Yes, do it.'].map((yes) => [no, yes])))('"%s", and then "%s" has the question put to them again; to that a yes is one', async (no, yes) => {
      const d = await unclear()
      await say(no)
      expect(await say(yes)).toMatch(AGAIN)
      expect(devices.sends).toEqual([])
      await say('Yes.')
      expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Yes, do it'])
      expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
    })
    it.each(['Okay.', 'Sure.', 'Thanks.', 'Good.', 'Why not.', 'Alright then.'])('"No.", and then "%s" sends nothing', async (words) => {
      const d = await unclear()
      await say('No.'); await say(words)
      expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
    })
    it.each(['No, leave it.', "It's not needed any more."])('and what is said once more, whole, is its answer: "%s"', async (words) => {
      const d = await unclear()
      await say(words)
      expect([decisions.get(d.id)!.how, devices.sends.length]).toEqual([expect.anything(), 1])
    })
  })
  describe('an offer to tell another', () => {
    const offered = async (order: string, asked_: RegExp): Promise<Decision> => { const d = await asks(); expect(await say(order)).toMatch(asked_); return d }
    const OFFERS: Array<[string, RegExp]> = [['Mail could use the short title', /^Shall I tell Mail: use the short title\?$/], ['tell Mail to scrap the whole project', /Mail.*\?$/]]
    it.each(OFFERS.flatMap(([order, back]) => [...NOES, 'No, leave it.', "It's not needed any more.", 'Cancel that.'].map((no) => [order, no, back] as const)))('%s: "%s" is to that, and what they were asked before it waits: it is not read again until they ask', async (order, no, back) => {
      const d = await offered(order, back)
      const heard = await say(no)
      expect(heard).toMatch(/^(?:Nothing sent|Okay|Chưa gửi gì cả|Được)\.?/)
      expect(heard).not.toMatch(AGAIN)
      expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
      expect(await say('What did Site ask?')).toMatch(AGAIN)
      // To that they may answer.
      await say('Yes.')
      expect(devices.sends.map((one) => [reader.agent(one.agentId)!.name, one.text.split('\n')[0]])).toEqual([['Site', 'Yes, do it']])
    })
    it.each(['Why not.', 'Yes, but not in Europe.', 'Only for the US.', 'Only the front.', 'After lunch.', 'Wait with that.', 'Wait until Monday.', 'Not before nine.', 'Yes, but make it short.', 'Hold it.', 'Okay, but quick.'])('and "%s" is no answer to the question before it', async (words) => {
      const d = await offered(...OFFERS[0]!)
      await say(words)
      expect(devices.sends.filter((one) => one.agentId === agents[0]!.id)).toEqual([])
      expect(decisions.get(d.id)!.how).toBeUndefined()
      // Nor does a yes to what Chief said then go there, but where it had asked that very question.
      if (!AGAIN.test(last()) && !/Site/.test(last())) { await say('Yes.'); expect(devices.sends.filter((one) => one.agentId === agents[0]!.id)).toEqual([]) }
    })
    it('but what names that question answers it', async () => {
      const d = await offered(...OFFERS[0]!)
      await say('take the doors')
      if (last().endsWith('?')) await say('Yes.')
      expect(devices.sends.map((one) => reader.agent(one.agentId)!.name)).toEqual(['Site'])
      expect(decisions.get(d.id)!.how).toBe('said')
    })
    it('and a yes still sends what was offered', async () => {
      await offered(...OFFERS[0]!)
      await say('Yes.')
      expect(devices.sends.map((one) => [reader.agent(one.agentId)!.name, one.text.split('\n')[0]])).toEqual([['Mail', 'use the short title']])
    })
  })
  it.each(['Never mind.', 'Forget it.', 'Bỏ đi.'])('what was said back of its own answer: "%s" sends nothing, and it stays', async (no) => {
    const d = await asks()
    expect(await say('Thôi.')).toMatch(/\?$/)
    await say(no)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  // "Okay, that is not sent." "Yes.": and it went.
  it.each(['Take them, wait, no.', "Don't tell anybody."])('"%s", and once Chief has said that nothing is sent, a yes has the question put to them again', async (words) => {
    const d = await asks()
    expect(await say(words)).toBe('Nothing sent.')
    expect(await say('Yes.')).toMatch(AGAIN)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it('and who names it then has answered it', async () => {
    const d = await asks()
    await say('Take them, wait, no.')
    await say('no, leave the doors')
    expect(decisions.get(d.id)).toMatchObject({ how: 'said' })
    expect(devices.sends.map((one) => reader.agent(one.agentId)!.name)).toEqual(['Site'])
  })
  // "Say it once more?" "None of them." "It is fine." "Yes.": three words ago that was the question.
  it.each(['None of them.', 'I am eating.', 'The other brush.', 'What time is it?'])('nor is it before them once Chief had asked something else, and answered what they said to that: "%s"', async (words) => {
    const d = await asks()
    expect(await say('tell everybody to stop for today')).toMatch(/whole message again\?$/)
    await say(words)
    await say('Yes.')
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  // "Delete the whole project?" "Yes.": that could not go out, and the yes went to the question before it.
  it.each(['Can you delete the entire project', 'maybe kill the project', 'không làm nữa'])('a yes to "%s", said back, sends that or nothing, and is no yes to the question before it', async (words) => {
    await asks()
    expect(await say(words)).toMatch(/\?$/)
    await say('Yes.')
    expect(devices.sends.filter((one) => one.text.startsWith('Yes, do it'))).toEqual([])
  })
  it.each(['next', 'the next one please'])('nor is it before them once they went on from it: "%s", "That was the last one.", "Yes."', async (words) => {
    const d = await asks()
    expect(await say(words)).toBe('That was the last one.')
    expect(await say('Yes.')).toMatch(AGAIN)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  it('"why not" to "Say it once more?" does nothing yet', async () => {
    const d = await asks()
    expect(await say('tell everybody to stop for today')).toMatch(/whole message again\?$/)
    await say('Why not.')
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  it.each(['What do they cost?', 'Are they tested?', 'Why?', 'Who asked for that?'])('but what they ask about it, "%s", and hear, leaves it before them', async (words) => {
    const d = await asks()
    mind = () => '<say>[calm] Forty a month.</say>'
    await say(words); await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  // "My boss has to say." "Take your time." "Yes.": and it was done.
  const ASIDE = ["I'm eating.", 'My boss has to say.', 'Hold them until the euros are tested.', 'That is too expensive.', 'Can you wait with them until Monday?', 'What if we skip it?', 'Did you watch the game last night?']
  it.each(ASIDE.flatMap((words) => ['Yes.', 'Yeah.', 'Do it.', 'Go ahead.', 'Why not.', 'No.'].map((yes) => [words, yes])))('"%s", an answer that asks nothing, and "%s": the question comes again', async (words, yes) => {
    const d = await asks()
    mind = () => '<say>[calm] That is all right.</say>'
    await say(words)
    if (decisions.get(d.id)!.how !== undefined || devices.sends.length || last().endsWith('?')) return
    expect(await say(yes)).toMatch(AGAIN)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
    await say(yes === 'No.' ? 'No.' : 'Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: yes === 'No.' ? 1 : 0, how: 'said' })
  })
  // "Louder now." "Yes.": they were glad, and the question was answered. It is said again at that loudness, and then a yes is to it.
  it.each([['louder', 'Louder now. Doors: Shall we take them?'], ["you're too loud", 'Quieter now. Doors: Shall we take them?']])('"%s" has the question said again as loud as they want it', async (words, said) => {
    const d = await asks()
    expect(await say(words)).toBe(said)
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  it('and whether their word arrived is no question about it', async () => {
    const d = await asks()
    await say('did Site get it'); if (!last().endsWith('?')) expect(await say('Yes.')).toMatch(AGAIN)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  // "Not yet": the second word of it alone is "okay", and "Open it, đúng không?" came back.
  it.each(['chưa được', 'Chưa được.', 'không được', 'chưa có'])('"%s" is never said back as a yes', async (words) => {
    const d = await asks()
    expect(await say(words)).not.toMatch(/Do it|take them, /i)
    expect(decisions.get(d.id)!.call).not.toBe(0)
  })
  it('and where they had asked for its view, and nobody can tell which that was, a yes sends nothing', async () => {
    const d = await asks()
    mind = () => '<say>[calm] That is all right.</say>'
    await say('Should we wait with that?'); await say('Yes.')
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  it.each(['Okay.', 'Good.', 'Sure.', 'Thanks.'])('and "%s" to that is only what it is', async (words) => {
    const d = await asks()
    mind = () => '<say>[calm] That is all right.</say>'
    await say('My boss has to say.'); await say(words)
    expect([devices.sends.length, decisions.get(d.id)!.how, AGAIN.test(last())]).toEqual([0, undefined, false])
  })
  it.each(['take the doors', 'No, leave it.', 'only for the US'])('while "%s", which names it, or says more than a yes, is an answer still', async (words) => {
    const d = await asks()
    mind = () => '<say>[calm] That is all right.</say>'
    await say('My boss has to say.'); await say(words)
    if (last().endsWith('?')) await say('Yes.')
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it('and to the question itself it lets go of that, as before', async () => {
    const d = await asks()
    await say('Never mind.')
    expect(decisions.get(d.id)!.how).toBeDefined()
  })
})

// They tapped and spoke at once. No word had shown yet, so the first that waits was brought, and 15 ms later their words were there: the Pro did not
// take the question any more, and they had their answer. It stayed before them, and their next "Yes." went to its agent (chiefTalk.e2e.ts, 2026-12-30).
describe('a question that did not get out any more, as they had spoken after all, is not before them', () => {
  /** The Pro says of its first clip after a while that it did not take it. */
  const unheard = async (isNew = false): Promise<Decision> => {
    const [d] = isNew ? [waits('Doors')] : await there('Doors'), says = devices.say.bind(devices)
    let n = 0
    devices.say = async (clip) => { if (n++) return says(clip); await new Promise((done) => setTimeout(done, 40)); return false }
    talk.line({ touch: 'talk' }); talk.line({ nothing: true }); await pass(15)
    mind = () => '<say>[calm] I only follow your agents.</say>'
    expect(await say('What time is it?')).toBe('I only follow your agents.')
    return d!
  }
  it.each(['Yes.', 'Do it.', 'No.', 'Okay.', 'Go ahead.', 'Never mind.'])('"%s" sends nothing', async (words) => {
    const d = await unheard()
    await say(words)
    expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([0, undefined])
  })
  it('and it is brought up by itself as if it had never been put: it had rested for an hour', async () => {
    const d = await unheard(true)
    const from = devices.clips.length
    talk.line({ over: 'silence' })
    for (let i = 0; i < 20 && devices.clips.length === from; i++) await pass(60_000)
    expect(last()).toMatch(/doors/i)
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('nor does the model read that it was said', async () => {
    await unheard()
    asked = []
    talk.fresh()
    await say('How far is Docs with the letter?')
    // What it did say is there.
    expect(asked[0]).toContain('I only follow your agents.')
    expect(asked[0]).not.toMatch(/You: "[^"]*Shall we take them/)
  })
  it('and once it is brought again it is, though the first one failed late', async () => {
    const d = await unheard()
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ call: 0, how: 'said' })
  })
  // The Pro had taken it, and it was cut off as their words were there. "Doors are ready…" goes on for four seconds, its question is the end of it.
  it.each([['before a sound of it', undefined, false], ['in the middle of what comes before the question', 500, false], ['as they had heard the question', 2_800, true]] as const)('and one that was cut off %s', async (_, heardFor, isPut) => {
    const [d] = await there('Doors')
    talk.line({ touch: 'talk' }); talk.line({ nothing: true }); await pass(15)
    const clip = devices.clips.at(-1)!
    expect(clip.text).toBe('The doors are ready. Shall we take them?')
    if (heardFor !== undefined) { talk.line({ speaks: { id: clip.id, voice: 90, began: 120 } }); await pass(heardFor) }
    mind = () => '<say>[calm] Forty a month.</say>'
    talk.line({ heard: { id: 'w1', text: 'What do they cost?', ms: heardFor ?? 0 } })
    talk.line({ said: { id: clip.id, ok: false } }); await pass(50)
    expect(last()).toBe('Forty a month.')
    await say('Yes.')
    expect(decisions.get(d!.id)!.how).toBe(isPut ? 'said' : undefined)
    expect(devices.sends).toHaveLength(isPut ? 1 : 0)
  })
  // One "Yes." was made out a second time as "Yes. Yes." while Chief said "I'll get that to them.", and the order went again (2026-12-31). An agent
  // takes most of a second to take it, and the voice as long to be made.
  it.each([1, 200, 690, 720, 900, 1_500, 3_000].flatMap((ms) => ['Yes. Yes.', 'Yes.', 'Go ahead.'].map((again) => [again, ms] as const)))('an order that a yes let go does not go again by another: "%s", %i ms after it', async (again, ms) => {
    talk.line({ touch: 'talk' }); await pass(50)
    const order = 'Mail could use the short title'
    expect(await say(order)).toBe('Shall I tell Mail: use the short title?')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(20)
    devices.taking = async () => { await new Promise((done) => setTimeout(done, 700)); return { ok: true } }
    const says = devices.say.bind(devices)
    devices.say = async (clip) => { await new Promise((done) => setTimeout(done, 300)); return await says(clip) }
    // The model gives it as well, in each way that it can, as it did that morning.
    mind = async () => {
      for (const words of [again, order, `${order}. Yes. ${again}`]) await delivery.tell(talk.turn()!, { agents: ['Mail'], message: 'Use the short title.', words })
      return '<say></say>'
    }
    talk.line({ heard: { id: 'y1', text: 'Yes.', ms: 0 } }); await pass(ms)
    talk.line({ heard: { id: 'y2', text: again, ms: 300 } }); await pass(8_000)
    expect(devices.sends).toMatchObject([{ text: 'use the short title' }])
    // They hear what became of it, and the same order goes again once they give it again.
    expect(devices.clips.slice(1).map(({ text }) => text).join(' ')).toMatch(/Sent to Mail!|Told Mail|it is with Mail|It is with Mail/i)
    expect(await say(order)).toBe('')
    await pass(1_000)
    expect(devices.clips.at(-1)!.text).toBe('Shall I tell Mail: use the short title?')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(20)
    await say('Yes.'); await pass(3_000)
    expect(devices.sends).toHaveLength(2)
  })
  it.each([['before a sound of it', undefined, 0], ['as they had heard what it asks', 3_000, 1]] as const)('nor does an offer stand that was cut off %s', async (_, heardFor, sent) => {
    await there('Doors'); talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Mail could use the short title')).toBe('Shall I tell Mail: use the short title?')
    const { id } = devices.clips.at(-1)!
    if (heardFor !== undefined) { talk.line({ speaks: { id, voice: 90, began: 120 } }); await pass(heardFor) }
    talk.line({ said: { id, ok: false } }); await pass(20)
    await say('Yes.')
    expect(devices.sends).toHaveLength(sent)
  })
  it('and to one cut off by a hum, a yes has it put to them again', async () => {
    const [d] = await there('Doors')
    talk.line({ touch: 'talk' }); talk.line({ nothing: true }); await pass(15)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    expect(await say('Yes.')).toBe('The doors are ready. Shall we take them?')
    expect([devices.sends.length, decisions.get(d!.id)!.how]).toEqual([0, undefined])
  })
  it('one that they had heard before stays before them, whatever clip after it did not get out', async () => {
    const [d] = await there('Doors'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    const says = devices.say.bind(devices)
    let n = 0
    devices.say = async (clip) => { if (n++) return says(clip); await new Promise((done) => setTimeout(done, 40)); return false }
    mind = () => '<say>[calm] Forty a month.</say>'
    talk.line({ heard: { id: 'q1', text: 'What do they cost?' } }); await pass(10)
    talk.line({ heard: { id: 'q2', text: 'What do they cost a month?' } }); await pass(80)
    await say('Yes.')
    expect(decisions.get(d!.id)).toMatchObject({ call: 0, how: 'said' })
  })
})

describe('Chief comes back with what waits, and is no nag', () => {
  /** A talk that Chief begins and nobody answers, minute by minute. */
  const unanswered = async (minutes: number): Promise<void> => { for (let i = 0; i < minutes; i++) { const from = devices.clips.length; await pass(60_000); if (devices.clips.length > from) talk.line({ over: 'silence' }) } }
  it('who goes for ten minutes and comes back hears of the same once more, and not each time', async () => {
    waits('Phone prices')
    await unanswered(1)
    for (let i = 0; i < 6; i++) {
      const wentAt = new Date().toISOString()
      reader.goes({ there: false, since: wentAt, lastWord: wentAt })
      await unanswered(11)
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt })
      await unanswered(3)
    }
    // As it opened, the first time that they come back, and then after twenty and forty minutes: at 0, 14, 42 and 84.
    expect(devices.clips).toHaveLength(4)
  })
  it.each([['Yes.', true], ['Yes, please.', true], ['No.', false], ['Later.', false]] as const)('one that they put off comes back with who waits, and "%s" to that tells it: %s', async (words, isTold) => {
    const phone = waits('Phone prices')
    await pass(20_100); await say('not now'); talk.line({ over: 'end' }); await pass(21 * 60_000)
    expect(last()).toBe("Site's still waiting. Want to hear the question?")
    const said = await say(words)
    expect([said === phone.spoken, devices.sends]).toEqual([isTold, []])
  })
  it('and one that they did hear comes back with "again"', async () => {
    const phone = waits('Phone prices')
    await pass(20_100); expect(await say('yes')).toBe(phone.spoken)
    await say('later'); talk.line({ over: 'end' }); await pass(121 * 60_000); expect(last()).toBe(phone.spoken)
    talk.line({ over: 'silence' })
    for (const { length } = devices.clips; devices.clips.length === length;) await pass(60_000)
    expect(last()).toBe("Site's still waiting. Want to hear the question again?")
    expect(await say('yes')).toBe(phone.spoken)
  })
})

// "Enough for now.", to the first of several, came back as "So keep separate builds?", and their next yes would have sent that (2026-12-30).
describe('they have had enough, in the middle of what waits', () => {
  const EN = ['Enough for now.', "That's enough.", "That's enough for now, thanks.", "Let's stop here.", "I'm done for now.", 'The rest later.', "Let's do the rest later.", 'No more for now.', 'I have to go.', 'Gotta go.', 'I need to run.', 'Stop.', "Let's leave it there.", "I'll do the rest on the screen.", 'Talk later.', 'Catch you later.', "Okay, that's enough for today.", "Sorry, I've got to go now.", 'I have a meeting now.', 'Not now.', "I'm busy."]
  const VI = ['Đủ rồi.', 'Tới đây thôi.', 'Dừng ở đây.', 'Để mấy cái kia sau.', 'Mấy cái còn lại để sau.', 'Bữa khác tiếp nhé.', 'Phải đi rồi.', 'Đi đây.', 'Thôi, đủ rồi nhé.', 'Anh phải đi họp.']
  /** Three wait, they have a minute, and the first is before them. */
  const first = async (): Promise<Decision[]> => {
    const all = ['Doors', 'Lamps', 'Signs'].map((topic) => waits(topic))
    await pass(21_000)
    expect(await say('Yes, all of them.')).toBe('The doors are ready. Shall we take them?')
    mind = () => '<say>[curious] So no, leave it?</say>'
    asked = []
    return all
  }
  it.each([...EN.map((words) => [words, "Nothing sent. Site's question is still open. Two more are waiting."]), ...VI.map((words) => [words, 'Chưa gửi gì. Site vẫn chờ câu trả lời. Còn hai việc khác đang chờ.'])])('"%s": the talk is over, and none of them is answered or put off', async (words, said) => {
    const all = await first()
    expect(await say(words)).toBe(said)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
    expect([asked, devices.sends, all.map(({ id }) => decisions.get(id)!.how)]).toEqual([[], [], [undefined, undefined, undefined]])
    await say('Yes.')
    expect(devices.sends).toEqual([])
    talk.line({ over: 'end' })
    const { length } = devices.clips
    await pass(50 * 60_000)
    expect(devices.clips).toHaveLength(length)
    // For today it is over until the morning.
    await pass(/today/.test(words) ? 22 * 60 * 60_000 : 15 * 60_000)
    expect(devices.clips.length).toBeGreaterThan(length)
  })
  it.each(['Enough for now.', 'I have to go.', "That's enough.", "Let's stop here.", 'Đi đây.'])('"%s" to "Got a minute?" is to all of it too', async (words) => {
    waits('Doors'); waits('Lamps')
    await pass(21_000)
    expect(await say(words)).toMatch(/^(?:I won't disturb you now|Sẽ không làm phiền lúc này)\.$/)
    expect([asked, devices.sends, devices.clips.at(-1)!.ends]).toEqual([[], [], true])
  })
  // "Stop." meant for an agent was heard as one to the question: whose that is lets them hear it, and say it again.
  describe('whose question stays open is said by name, and that nothing went', () => {
    it.each([['Stop.', "Nothing sent. Site's question is still open."], ['No, stop.', "Nothing sent. Site's question is still open."], ['Enough.', "Nothing sent. Site's question is still open."], ['Dừng.', 'Chưa gửi gì. Site vẫn chờ câu trả lời.'], ['Dừng lại.', 'Chưa gửi gì. Site vẫn chờ câu trả lời.'], ['Đủ rồi.', 'Chưa gửi gì. Site vẫn chờ câu trả lời.']])('"%s" to the only one', async (words, said) => {
      const d = waits('Doors'); talk.line({ touch: 'next', decision: d.id }); await pass(50)
      expect(await say(words)).toBe(said)
      expect([devices.sends, decisions.get(d.id)!.how, devices.clips.at(-1)!.ends]).toEqual([[], undefined, true])
    })
    it.each([['Stop.', "Nothing sent. Docs' question is still open. Two more are waiting."], ['Dừng.', 'Chưa gửi gì. Docs vẫn chờ câu trả lời. Còn hai việc khác đang chờ.']])('"%s" with two others: they are counted without it', async (words, said) => {
      waits('Signs')
      const d = waits('Doors'); waits('Lamps')
      talk.line({ touch: 'next', decision: d.id }); await pass(50)
      expect(await say(words)).toBe(said)
    })
    it('right behind an answer that went, nothing says that it did not', async () => {
      await first()
      await say('Yes.')
      expect(devices.sends).toHaveLength(1)
      expect(await say("Let's stop here.")).toMatch(/^\S+ question is still open\. One more is waiting\.$/)
    })
  })
  it('the one before them alone stays open, and with none they part', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say('Enough for now.')).toBe("Nothing sent. Site's question is still open.")
    talk.line({ over: 'end' })
    decisions.close(d!.id, 'moved_on', {}, 'x')
    talk.line({ touch: 'talk' }); await say('how is Site')
    expect(await say('Enough for now.')).toBe('I\'m here if you need me.')
    expect(devices.sends).toEqual([])
  })
  it.each(['Stop.', 'no, stop', 'dừng lại'])('"%s", right after something went, may be to that', async (words) => {
    await first()
    await say('Yes.')
    expect(await say(words)).not.toMatch(/more (?:is|are) waiting|is still open|đang chờ/)
    expect(await say("Let's stop here.")).toMatch(/more (?:is|are) waiting|is still open/)
  })
  it('nor is there silence where nothing was asked', async () => {
    await there('Beta'); talk.line({ touch: 'talk' }); await say('how is Site')
    expect(await say("Yes, and that's enough for now.")).toBe('One more is waiting.')
  })
  it('a question of Chief\'s own is dropped with it', async () => {
    await first()
    expect(await say('tell Mail to scrap the whole project')).toMatch(/\?$/)
    const from = devices.sends.length
    expect(await say('Enough for now.')).toBe("Nothing sent. Site's question is still open. Two more are waiting.")
    await say('Yes.')
    expect(devices.sends).toHaveLength(from)
  })
  it.each([['Yes. Enough for now.', 0], ["No. That's enough for today.", 1], ['Yes, and that\'s enough for now.', 0], ['Yes, do it. I have to go.', 0], ['Có. Đủ rồi.', 0]])('"%s": the answer goes, and the next one does not come', async (words, call) => {
    const all = await first()
    expect(await say(words)).toMatch(/(?:Two more are waiting|Còn hai việc đang chờ)\.$/)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
    expect(decisions.get(all[0]!.id)).toMatchObject({ call, how: 'said' })
    expect([devices.sends.length, asked]).toEqual([1, []])
  })
  it.each(['two are enough', "that's enough tests, ship it", 'stop the old one', "it's not enough", 'stop it', 'go', 'is that enough?', 'I have to go through it first', 'leave the rest out', "that's enough of a gap"])('"%s" is not the end of it', async (words) => {
    await first()
    await say(words)
    expect(last()).not.toMatch(/more (?:is|are) waiting|is still open/)
    expect(devices.clips.at(-1)?.ends).not.toBe(true)
  })
  it('nor where the question is just that', async () => {
    const d = waits('Lamps', { question: 'Is one lamp enough, or a second one?', options: ['One is enough', 'A second one'], spoken: 'The hall is bright. Is one lamp enough?', topic: 'Hall lamps' }), stop = waits('Pump', { question: 'Go on with the pump, or stop here?', options: ['Go on', 'Stop here'], spoken: 'The pump is loud. Go on, or stop here?', topic: 'Pump' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    await say("That's enough.")
    expect(last()).not.toMatch(/more (?:is|are) waiting|is still open/)
    talk.line({ touch: 'next', decision: stop.id }); await pass(50)
    await say('Stop here.')
    expect(last()).not.toMatch(/more (?:is|are) waiting|is still open/)
  })
})
describe('what they want all of, one after the other', () => {
  it('"Later." is to the one before them, and the next comes with it', async () => {
    const all = ['Doors', 'Lamps', 'Signs'].map((topic) => waits(topic))
    await pass(21_000)
    await say('Yes, all three.')
    expect(await say('Later.')).toBe("I'll ask again in an hour. Docs asks: The lamps are ready. Shall we take them?")
    expect(await say('Later.')).toBe("I'll ask again in an hour. Shop asks: The signs are ready. Shall we take them?")
    expect(await say('Yes.')).toMatch(WENT)
    expect(all.map(({ id }) => decisions.get(id)!.how)).toEqual(['later', 'later', 'said'])
  })
})

// "Later.", and at once a question, whose words were there first: both answers came within some milliseconds, the Pro was still saying the one, and nobody said
// the other again (chiefHurry.e2e.ts, seed 7).
describe('an answer that comes while Chief still says the one before it', () => {
  const both = async (): Promise<number> => {
    await there('Beta')
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] Four came in this morning.</say>'
    await say('hello')
    const { id } = devices.clips.at(-1)!
    devices.takes = () => false
    expect(await say('How many orders came in?')).toBe('')
    devices.takes = () => true
    return id
  }
  it('is said after that', async () => {
    const id = await both(), from = devices.clips.length
    await pass(2_000)
    expect(devices.clips).toHaveLength(from)
    talk.line({ said: { id, ok: true } })
    await pass(400)
    expect(devices.clips.slice(from).map(({ text, answers }) => [text, answers])).toEqual([['Four came in this morning.', undefined]])
  })
  it('also where the model says it piece by piece, and the first of it was refused', async () => {
    await talk.close()
    const book = new Book(dir), said = '<say>[calm] Four came in this morning. Two are for tomorrow.</say>'
    const session: Session = { ask: async (_, { onText } = { timeoutMs: 1 }) => { onText?.('<say>[calm] Four came in this morning. Tw', false); await new Promise((go) => { setTimeout(go, 40) }); return { text: said, tokens: 1, run: { out: said, ms: 1 } } }, close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, trace })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
    devices.takes = (clip) => clip.answers === undefined
    await say('How many orders came in?'); await pass(1_000)
    expect(devices.clips.map(({ text }) => text)).toEqual(['Four came in this morning. Two are for tomorrow.'])
  })
  it('and one that is never taken leaves what they had heard before it', async () => {
    waits('Doors'); waits('Lamps'); waits('Signs')
    talk.line({ touch: 'talk' })
    expect(await say('what needs me?')).toMatch(/Which one/)
    devices.takes = () => false
    expect(await say('how is Site')).toBe('')
    devices.takes = () => true
    asked = []
    expect(await say('All of them.')).toMatch(/are ready\. Shall we take them\?$/)
    expect(asked).toEqual([])
  })
  it('also where that is over by then, and the Pro waits for no answer any more', async () => {
    await there('Beta')
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] Four came in this morning.</say>'
    devices.takes = (clip) => clip.answers === undefined
    await say('How many orders came in?'); await pass(400)
    expect(last()).toBe('Four came in this morning.')
    expect(devices.clips.at(-1)!.answers).toBeUndefined()
  })
  it.each([['also where only the microphone has opened behind the first, as it does each time', false], ['and not where they have said more: the light thinks about that', true]])('%s', async (_, goesOn) => {
    await there('Beta')
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] Four came in this morning.</say>'
    devices.takes = (clip) => clip.answers === undefined
    const from = devices.clips.length
    await say('How many orders came in?')
    talk.line({ speaking: true })
    if (goesOn) talk.line({ perhaps: { id: 'v99', text: 'and how is Site doing' } })
    await pass(5_000)
    expect(devices.clips).toHaveLength(goesOn ? from : from + 1)
  })
  it('and not where they have said something else by then, nor once the talk is over', async () => {
    const id = await both(), from = devices.clips.length
    mind = () => '<say>[calm] It is fine.</say>'
    await say('and how is Site')
    talk.line({ said: { id, ok: true } })
    await pass(400)
    expect(devices.clips.slice(from).map(({ text }) => text)).toEqual(['It is fine.'])
  })
  it('nor where the Pro takes nothing for another reason: once, and no more', async () => {
    const id = await both(), from = devices.pieces.length
    let tried = 0
    devices.takes = () => { tried++; return false }
    talk.line({ said: { id, ok: true } })
    await pass(5_000)
    expect([tried, devices.pieces.length]).toEqual([1, from])
  })
})

it('what they were asked is theirs to hear and answer for as long as the talk is on, and at another Pro, and no longer', async () => {
  const [d] = await there('Beta')
  talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  expect(decisions.busy(d!.id)).toBe(true)
  talk.line({ over: 'lost' })
  expect(decisions.busy(d!.id)).toBe(true)
  talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  talk.line({ over: 'silence' })
  expect(decisions.busy(d!.id)).toBe(false)
})

it.each(['What did you say?', 'What did you just say?', 'Sorry, what did you say?', 'What did you ask?'])('"%s" asks for it once more, and not for what Chief would do', async (words) => {
  const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  const said = last()
  expect(await say(words)).toBe(said)
  expect(asked).toEqual([])
})
it('and "What do you say?" is that', async () => {
  const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
  expect(await say('What do you say?')).toMatch(/^I'd /)
})

// To the one that asks, by Chief: "Tell him no." went there in these very words, and "Say yes." was asked back.
describe('a yes or a no that they have passed on', () => {
  // Its mark was lost on the way: "Yes?" was said back, and "tell him yes?" sent (2026-12-30).
  it.each([['Tell him yes?', /^Beta: do it, to Site\?$/], ['Tell them yes?', /^Beta: do it, to Site\?$/], ['Answer yes?', /^Beta: do it, to Site\?$/], ['Tell him no?', /^Beta: leave it, to Site\?$/],
    // What would only want their nod behind "open it" is all of the answer here.
    ['Tell him okay?', /^Beta: do it, to Site\?$/], ['Tell them ok?', /^Beta: do it, to Site\?$/], ['Tell him all right?', /^Beta: do it, to Site\?$/], ['Just say okay?', /^Beta: do it, to Site\?$/], ['Bảo nó ok?', /^Beta: do it, gửi Site nhé\?$/], ['Nói với nó là ok?', /^Beta: do it, gửi Site nhé\?$/]])('"%s" is asked rather than said: it is said back, and sends nothing', async (words, back) => {
    const [d] = await there('Beta')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say(words)).toMatch(back)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(decisions.get(d!.id)!.how).toBe('said')
  })
  it.each([['Tell him no.', 1], ['Tell them yes.', 0], ['Tell her not yet.', 1], ['Answer yes.', 0], ['Say no.', 1], ['Just say yes.', 0], ['Tell it to go ahead.', 0], ['Bảo nó là có.', 0], ['Trả lời là không.', 1], ['Tell him okay.', 0], ['Tell him yes, okay?', 0], ['Tell him no, okay?', 1], ['Tell him to go ahead, okay?', 0], ['Trả lời ok nhé?', 0]])('"%s" is that, to what they were just asked', async (words, call) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say(words as string)
    expect([decisions.get(d!.id)!.call, devices.sends.length, asked]).toEqual([call, 1, []])
    expect(devices.sends[0]!.text).toMatch(call ? /^No, leave it\n/ : /^Yes, do it\n/)
  })
  // Said twice it was asked back: "Shall I tell Site: yes, tell them to go ahead?" (2026-12-30).
  it.each([['Yes, tell him yes.', 0], ['Yes, tell them to go ahead.', 0], ['Yeah, tell it to do it.', 0], ['Sure, tell him to go ahead.', 0], ['No, tell him no.', 1], ['No, tell them not yet.', 1], ['Ừ, bảo nó làm đi.', 0], ['Không, bảo nó đừng.', 1]])('"%s" says it twice, and is that', async (words, call) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say(words as string)
    expect([decisions.get(d!.id)!.call, devices.sends.length, asked]).toEqual([call, 1, []])
    expect(devices.sends[0]!.text).toMatch(call ? /^No, leave it\n/ : /^Yes, do it\n/)
  })
  it.each(['No, tell him yes.', 'Yes, tell him no.', 'Yes, tell him to wait.', 'Yes, tell him okay?', 'Yes, tell him yes on Friday.', 'Yes, tell him I said maybe.', 'Yes, tell my mother yes.', 'Yes, you tell him.'])('"%s" is not simply that: code sends nothing', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    mind = () => '<say></say>'
    await say(words)
    expect([devices.sends, decisions.get(d!.id)!.how]).toEqual([[], undefined])
  })
  it('and right after something went to another, "him" may be that one', async () => {
    const [d] = await there('Beta', 'Lamps')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say('tell Mail to stop the letters'); await say('what else')
    const from = devices.sends.length
    await say('Tell him no.')
    for (const { text } of devices.sends.slice(from)) expect(text).not.toMatch(/^No, leave it\n/)
  })
  it('and with a question of Chief\'s own in between, or none, it is not', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say('tell Mail to stop the letters')
    await say('Tell him no.')
    expect(decisions.get(d!.id)!.call).toBeUndefined()
  })
  it.each(['Tell him no more than two.', 'Say yes to the first one.', 'tell Docs yes', 'Tell him no, use the blue one.'])('"%s" says more than that', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say(words)
    for (const { text } of devices.sends) expect(text).not.toMatch(/^(?:Yes, do it|No, leave it)\n/)
  })
})
it.each(['Quiet.', 'Quiet, please.'])('"%s" is to Chief, but where it is one of their options', async (words) => {
  await there('Beta'); talk.line({ touch: 'talk' }); await say('how is Site')
  asked = []
  await say(words)
  expect([asked, devices.clips.at(-1)!.ends]).toEqual([[], true])
  const d = waits('Horn', { question: 'Loud or quiet?', options: ['Loud', 'Quiet'], spoken: 'The horn is in. Loud or quiet?', topic: 'Horn', yes: undefined, no: undefined })
  talk.line({ touch: 'next', decision: d.id }); await pass(50)
  await say('Quiet.')
  expect(decisions.get(d.id)!.call).toBe(1)
})
it.each(['See you tomorrow.', 'See you on Monday.', 'Mai gặp nhé.'])('"%s" is a goodbye', async (words) => {
  await there('Beta'); talk.line({ touch: 'talk' }); await say('how is Site')
  asked = []
  await say(words)
  expect([asked, devices.clips.at(-1)!.ends]).toEqual([[], true])
})

// Heard as one hears it, in both languages (2026-12-30): the first got "I have not seen anything about that.", and so did the others.
describe('small words after an answer', () => {
  const answered = async (words: string, says: string): Promise<void> => {
    talk.line({ touch: 'talk' }); await pass(50)
    mind = () => `<say>[calm] ${says}</say>`
    await say(words)
    asked.length = 0
  }
  it.each([['how is Docs?', 'Docs is done with it.', 'Got it, bye.'], ['how is Docs?', 'I have not seen anything about that.', "I'm good, thanks. Bye."], ['Docs sao rồi?', 'Chưa thấy ai nhắc chuyện đó.', 'Cảm ơn em, chào nhé.'], ['Docs sao rồi?', 'Docs viết xong rồi.', 'Cảm ơn, chào nhé.']])('"%s" "%s" "%s" ends the talk', async (words, says, bye) => {
    await answered(words, says)
    expect(await say(bye)).not.toBe('')
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect(asked).toEqual([])
  })
  it.each([['how is Docs?', 'Docs is done with it.', 'Understood.'], ['how is Docs?', 'Docs is done with it.', 'I heard you.'], ['how is Docs?', 'Docs is done with it.', 'Okay, noted.'], ['Docs sao rồi?', 'Docs viết xong rồi.', 'Nghe rồi.'], ['Docs sao rồi?', 'Docs viết xong rồi.', 'Ok hiểu rồi.']])('"%s" "%s" "%s" is heard, and nothing is said to it', async (words, says, note) => {
    await answered(words, says)
    expect(await say(note)).toBe('')
    expect(asked).toEqual([])
  })
  it.each([['how is Docs?', 'Docs is done with it.', 'Can you say that again slowly?'], ['how is Docs?', 'Docs is done with it.', 'Once more, please.'], ['Docs sao rồi?', 'Docs viết xong rồi.', 'Nói lại xem nào.'], ['Docs sao rồi?', 'Docs viết xong rồi.', 'Nhắc lại đi em.']])('"%s" "%s" "%s" has that said again', async (words, says, again) => {
    await answered(words, says)
    expect(await say(again)).toBe(says)
    expect(asked).toEqual([])
  })
  it.each(['Say it.', 'Say that.', 'Say it, please.'])('"%s" after an offer is not that: the offer is not simply made again, and code sends nothing', async (words) => {
    await answered('how is Docs', 'I have not seen anything about that.')
    expect(devices.clips.at(-1)!.text).toMatch(/Shall I ask Docs\?$/)
    mind = () => '<say>[calm] The model has read it.</say>'
    expect(await say(words)).toBe('The model has read it.')
    expect([asked.length > 0, devices.sends]).toEqual([true, []])
  })
})

// Two words that ask, in Vietnamese, and the second is a no by itself (2026-12-30).
describe('"được chưa?" to what they were just asked', () => {
  const asks = async (): Promise<Decision> => { const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50); mind = () => '<say>[calm] Thử xong hết rồi.</say>'; return d! }
  it.each(['Chắc không?', 'Chắc chưa?', 'Ổn không?', 'Đi chưa?'])('"%s" is answered, and sends nothing', async (words) => {
    const d = await asks()
    expect(await say(words)).toContain('Thử xong hết rồi.')
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it.each(['Được không?', 'Vậy được không?', 'Đi không?', 'Chắc không?'])('"%s" is answered, and a yes after it has the question again, as after "is that okay?"', async (words) => {
    const d = await asks()
    await say(words)
    expect(await say('Ừ, làm đi.')).toMatch(/\?$/)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Ừ.')
    expect(decisions.get(d.id)!.call).toBe(0)
  })
  it('"Chắc không?" is for Chief also where they had spoken English before', async () => {
    await asks()
    mind = () => '<say>[calm] All tested.</say>'
    await say('is it tested?')
    await say('Shop, use the short title.')
    const from = devices.clips.length
    await say('what waits?')
    expect(devices.clips.length).toBeGreaterThan(from)
    expect(await say('Chắc không?')).toBe('[calm] All tested.'.slice(7))
  })
  it.each(['Được chưa?', 'Đúng không?', 'Có chưa?', 'Rồi được chưa?', 'Được chưa'])('"%s" is answered, sends nothing, and their yes after it counts', async (words) => {
    const d = await asks()
    expect(await say(words)).toContain('Thử xong hết rồi.')
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Ừ, làm đi.')
    expect(decisions.get(d.id)!.call).toBe(0)
  })
  it.each(['Không?', 'Chưa?', 'Dạ không?', 'Ok, không.', 'Có. Không.'])('"%s" is a no they are not sure of: it is said back', async (words) => {
    const d = await asks()
    expect(await say(words)).toMatch(/gửi Site nhé\?$/)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it.each(['Để sau được không?', 'Chờ chút được không?', 'Mai được không?'])('"%s" puts it off, as before', async (words) => {
    const d = await asks()
    await say(words)
    expect([devices.sends, decisions.get(d.id)!.how, asked]).toEqual([[], 'later', []])
  })
})

describe('"No, okay?" is the no', () => {
  it.each([['No, okay?', /^Beta: leave it, to Site\?$/], ['No, okay.', /^Beta: leave it, to Site\?$/], ['No, alright?', /^Beta: leave it, to Site\?$/], ['No, yes.', /^Beta: do it, to Site\?$/], ['No, wait. Okay.', /^Beta: do it, to Site\?$/]])('"%s"', async (words, back) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    expect(await say(words)).toMatch(back)
    expect(devices.sends).toEqual([])
  })
})

// The way a no is said to somebody younger: "không em." got "Sẽ nhắc giúp sau.", and the no reached nobody (2026-12-30).
describe('a yes and a no with "em" behind it', () => {
  it.each([['Ừ em.', 0], ['Ừ em nhé.', 0], ['Có em.', 0], ['Được em.', 0], ['Được rồi em.', 0], ['Được chứ em.', 0], ['Đồng ý em.', 0], ['Làm đi em.', 0], ['Duyệt đi em.', 0], ['Chốt luôn em.', 0], ['Ừ, làm đi em.', 0], ['Đúng rồi em.', 0], ['Được chứ.', 0],
    ['Không em.', 1], ['Không em ơi.', 1], ['Không nhé em.', 1], ['Không đâu em.', 1], ['Chưa em.', 1], ['Chưa nhé em.', 1], ['Chưa được em.', 1], ['Đừng em.', 1], ['Không đâu.', 1], ['Chưa đâu.', 1], ['Chưa được đâu em.', 1]])('"%s" is that', async (words, call) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say(words as string)
    expect([decisions.get(d!.id)!.call, devices.sends.length, asked]).toEqual([call, 1, []])
  })
  // It is how people speak to somebody younger, and Chief is not the only one there: "Nói đi em." had ended a project.
  it.each([['Ừ em.', 0], ['Được em.', 0], ['Làm đi em.', 0], ['Không em.', 1], ['Chưa nhé em.', 1]])('"%s" may be to somebody in the room: whose it is is asked', async (words, call) => {
    let times = 0, odds = 3
    whom = async () => { times++; return odds }
    const says = async (said: string, of: number): Promise<unknown[]> => {
      odds = 3
      const [d] = await there('Beta')
      talk.line({ touch: 'talk' }); await pass(50); await say('how is Docs')
      talk.line({ touch: 'next', decision: d!.id }); await pass(50)
      const from = devices.sends.length
      ;[times, odds] = [0, of]
      await say(said)
      return [times, devices.sends.length - from, decisions.get(d!.id)!.call]
    }
    expect(await says(words as string, -7)).toEqual([1, 0, undefined])
    expect(await says(words as string, 3)).toEqual([1, 1, call])
  })
  it.each(['Nói đi em.', 'Cứ nói đi em.', 'Hỏi đi em.', 'Kể đi em.'])('"%s" asks somebody to speak, and is no yes to what Chief would pass on', async (words) => {
    await start(); talk.line({ touch: 'talk' }); await pass(50)
    mind = () => '<say>[calm] I have not seen anything about that.</say>'
    await say('how is Docs with that')
    expect(last()).toMatch(/Shall I ask Docs\?$/)
    mind = () => '<say></say>'
    await say(words)
    expect(devices.sends).toEqual([])
  })
  it.each(['Có em Lan rồi.', 'Không em nào làm.', 'Tuỳ em.', 'Không sao đâu em.', 'Không vội đâu em.', 'Không biết em.', 'Được em nào giúp?', 'Không em?'])('"%s" is none: code sends nothing', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    mind = () => '<say></say>'
    await say(words)
    expect([devices.sends, decisions.get(d!.id)!.how]).toEqual([[], undefined])
  })
})

// "Good, do it." went, and "great, go ahead." was the model's (2026-12-30).
describe('they like it, and say yes', () => {
  it.each([['Great, go ahead.', 0], ['Great, yes.', 0], ['Perfect, do it.', 0], ['Nice, do it.', 0], ['Cool, yes please.', 0], ['Awesome. Go ahead.', 0], ['Lovely, go for it.', 0], ['Tốt, làm đi.', 0], ['Hay đó, làm đi.', 0], ['Ngon, làm đi em.', 0], ['Great, leave it.', 1], ['Perfect. Leave it.', 1], ['Great, but not yet.', 1]])('"%s" is that', async (words, call) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say(words as string)
    expect([decisions.get(d!.id)!.call, devices.sends.length, asked]).toEqual([call, 1, []])
  })
  it.each(['Great, go home.', 'Nice, do that again.', 'Great, how is Docs?', 'Nice, who did that?', 'Great work.', 'Great, okay.', 'Good, okay.', 'Good, fine.', 'Cool, no.', 'Good, no.', 'Hay có.', 'Hay thôi.', 'Good, thanks.', 'Perfect.', 'Great, yes?', 'Great, go ahead?', 'Good, is it tested?', 'Nice do', 'Good morning, yes.', 'Nice leave it alone.'])('"%s" sends nothing by code', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    mind = () => '<say></say>'
    await say(words)
    expect([devices.sends, decisions.get(d!.id)!.how]).toEqual([[], undefined])
  })
})

// "No." got "What would you like instead?", and these nothing at all (2026-12-30).
describe('they want none of two', () => {
  const box = async (): Promise<Decision> => {
    await talk.close()
    const d = waits('Box', { question: 'Dark green or light green for the box?', options: ['Dark green', 'Light green'], spoken: 'Dark green or light green for the box?', yes: undefined, no: undefined })
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, began: [d.id] })
    await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50)
    mind = () => '<say></say>'
    return d
  }
  it.each(['Neither.', 'Neither of them.', 'None of them.', 'No, neither.', "I don't like either.", 'Không cái nào.', 'Không cái nào hết em.', 'Cả hai đều không.'])('"%s": they are asked what instead', async (words) => {
    const d = await box()
    expect(await say(words)).toMatch(/^(?:What would you like instead\?|Vậy muốn thế nào\?)$/)
    expect([devices.sends, decisions.get(d.id)!.how, asked]).toEqual([[], undefined, []])
  })
  it.each(['Thôi.', 'Thôi em.', 'Bỏ đi.'])('"%s": they are asked whether it is needed at all', async (words) => {
    const d = await box()
    expect(await say(words)).toMatch(/không cần nữa, đúng không\?$/)
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('"Neither." to whether something is done is no answer that code can tell', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say('Neither.')
    expect(devices.sends).toEqual([])
  })
})

// "May I ask": it was heard as "let me ask somebody", and nobody answered their question (2026-12-30).
describe('"cho anh hỏi" with a question before them', () => {
  it.each(['Cho anh hỏi, Docs sao rồi?', 'Cho anh hỏi chút, hôm nay có mấy đơn?', 'Em ơi, cho anh hỏi, máy in của anh sao rồi?', 'Cho anh xem Docs làm tới đâu rồi.', 'May I ask, how is Docs?'])('"%s" is answered, and the question stays', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    mind = () => '<say>[calm] Docs xong rồi, sáng nay.</say>'
    await say(words)
    expect(asked.length).toBeGreaterThan(0)
    expect([devices.sends, decisions.get(d!.id)!.how]).toEqual([[], undefined])
  })
  it('and "cho anh hỏi vợ đã" still wants time for it', async () => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    await say('Cho anh hỏi vợ đã.')
    expect([asked, devices.sends, decisions.get(d!.id)!.how]).toEqual([[], [], 'later'])
  })
  it.each(['Mấy trang vậy? Ừ em.', 'Mấy trang vậy? Không em.', 'Thôi. Mấy trang vậy?', 'Ừ, in đi. Mấy trang vậy?'])('"%s": the model that answers it has its tools, for what stands beside it', async (words) => {
    const [d] = await there('Beta'); talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    const plain: unknown[] = []
    mind = () => { plain.push(talk.turn()?.isPlain === true); return '<say>[calm] Hai trang.</say>' }
    await say(words)
    expect(plain[0]).toBe(false)
  })
})


// Part 13 e2: "Where was I?" after Chief broke in. A line of the talk keeps where their words were, never the words.
describe('where they were', () => {
  const REFUNDS = 'Fix the refund button: people cannot get their money back.'
  /** Chief breaks in for [topic], and they answer it through Chief, which lands in that agent as theirs. */
  const breaksIn = async (topic: string, answer = true): Promise<Decision> => {
    const d = waits(topic); talk.changed(); await pass(21_000)
    expect(last()).toMatch(/minute|time/i)
    await say('yes')
    if (!answer) return d
    expect(await say('yes, do it')).toMatch(WENT)
    reader.write(reader.agent(d.agent)!, 'person', 'Yes, do it')
    await pass(60_000)
    return d
  }

  it('is what they last wrote before it, in their words, how that stands now, and no model is asked', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', REFUNDS, { state: 'working' })
    await pass(5 * 60_000)
    await breaksIn('Beta')
    const from = asked.length
    // What is kept is where the words are: the talk has no words of theirs before Chief says them.
    expect(readFileSync(join(dir, 'talk.jsonl'), 'utf8')).not.toContain('refund')
    expect(await say('where was I?')).toBe(`Before I interrupted at 12:05, your last message was to Shop. "${REFUNDS}" Shop is still working.`)
    expect(await say('mình đang làm gì vậy')).toBe(`Lúc Chief ngắt lời là 12 giờ 5 phút. Tin nhắn gần nhất trước đó gửi cho Shop là "${REFUNDS}" Shop vẫn đang làm.`)
    expect(asked).toHaveLength(from)
  })

  it('names a second agent written to just before, and what Chief broke in with where it still waits', async () => {
    const [, docs, shop] = agents
    reader.write(docs!, 'person', 'Put the new menu on the start page.')
    await pass(4 * 60_000)
    reader.write(shop!, 'person', REFUNDS, { state: 'failed' })
    await pass(60_000)
    await breaksIn('Beta', false)
    const said = await say('where was I'); await pass(5_000)
    // In one breath: their words are cut, never how it stands now.
    expect(said || last()).toMatch(/^Before I interrupted at 12:05, your last message was to Shop\. "Fix the refund[^"]*" Shop stopped because of an error\. Before that, you wrote to Docs\. My earlier question still needs an answer\.$/)
    const vi = await say('mình đang làm gì vậy')
    expect(vi).toMatch(/^Lúc Chief ngắt lời là 12 giờ 5 phút\. Tin nhắn gần nhất trước đó gửi cho Shop là "Fix the[^"]*" Shop gặp lỗi nên đã dừng\. Trước đó là tin nhắn gửi cho Docs\. Câu Chief hỏi lúc nãy vẫn đang chờ trả lời\.$/)
    for (const one of [said || last(), vi]) expect(one.length).toBeLessThanOrEqual(MOST_LETTERS)
  })

  it('is the first time it broke in where nothing of theirs came between, and says how long it had been', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', REFUNDS)
    await pass(40 * 60_000)
    await breaksIn('Beta')
    // The talk ends; Chief begins none for an hour after it began one.
    talk.line({ over: 'silence' })
    await pass(61 * 60_000)
    await breaksIn('Cover')
    expect(await say('where was I?')).toBe(`When I interrupted at 12:40, your last message to an agent was 40 minutes earlier. You wrote to Shop, "${REFUNDS}" Shop has stopped for now.`)
    expect(await say('mình đang làm gì vậy')).toBe(`Lúc Chief ngắt lời là 12 giờ 40 phút. Tin nhắn cuối cùng trước đó cách 40 phút, gửi cho Shop. "${REFUNDS}" Shop đang dừng.`)
  })

  // Nobody knows from its state that an agent at rest is done: a wrong "done" is what is never said.
  it('of an agent at rest, says its own question that waits, its own word that it is done, or that it stopped for now', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', REFUNDS)
    await pass(60_000)
    await breaksIn('Beta')
    expect(await say('where was I?')).toBe(`Before I interrupted at 12:01, your last message was to Shop. "${REFUNDS}" Shop has stopped for now.`)
    reader.write(shop!, 'agent', 'The refund button is not done yet.')
    expect(await say('where was I?')).toMatch(/ Shop has stopped for now\.$/)
    reader.write(shop!, 'agent', 'The refund button works again: all done.')
    expect(await say('where was I?')).toMatch(/ Shop has finished\.$/)
    expect(await say('mình đang làm gì vậy')).toMatch(/ Shop đã làm xong\.$/)
    decisions.add({ kind: 'design', agent: shop!.id, message: reader.write(shop!, 'agent', 'Refund to the card or as credit?').n, question: 'Refund to the card or as credit?', options: ['To the card', 'As credit'], facts: [], spoken: 'Refund to the card or as credit?', pick: 0, why: '' })
    expect(await say('where was I?')).toMatch(/ Shop has a question for you\.$/)
    expect(await say('mình đang làm gì vậy')).toMatch(/ Shop có câu hỏi\.$/)
  })

  it('is not what turned out to be no words of theirs', async () => {
    const [, , shop] = agents
    const theirs = reader.write(shop!, 'person', REFUNDS)
    await pass(60_000)
    await breaksIn('Beta')
    // Listen found it was a program's after all.
    reader.said.get(shop!.id)!.find((one) => one.n === theirs.n)!.from = 'other'
    expect(await say('where was I?')).toBe("I can only go by your messages to agents. I can't see any from before I interrupted at 12:01.")
  })

  it('says what it does not know, and never guesses from what the agents did', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'agent', 'The refunds are done.')
    await breaksIn('Beta')
    expect(await say('where was I?')).toBe("I can only go by your messages to agents. I can't see any from before I interrupted at noon.")
    expect(await say('mình đang làm gì vậy')).toBe('Chief chỉ thấy những gì đã nhắn cho các agent. Trước lúc Chief ngắt lời vào 12 giờ trưa, không thấy tin nhắn nào.')
  })

  it('where it has not broken in, says so only of the computers it hears from', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', REFUNDS)
    await pass(60_000)
    expect(await say('where was I?')).toBe(`I haven't interrupted you in the last eight hours. Your last message was to Shop at noon. "${REFUNDS}"`)
    expect(await say('mình đang làm gì vậy')).toBe(`Tám tiếng qua Chief chưa ngắt lời lần nào. Tin nhắn gần nhất gửi cho Shop lúc 12 giờ trưa là "${REFUNDS}"`)
    reader.away = ['Mac 1']
    expect(await say('where was I?')).toBe(`I haven't interrupted you here in the last eight hours. I can't reach Mac 1 right now. Your last message was to Shop at noon. "${REFUNDS}"`)
    expect(await say('mình đang làm gì vậy')).toBe(`Tám tiếng qua Chief chưa ngắt lời lần nào trên máy này. Hiện chưa kết nối được với Mac 1. Tin nhắn gần nhất gửi cho Shop lúc 12 giờ trưa là "${REFUNDS}"`)
    reader.away = []
    reader.old = ['Laptop']
    expect(await say('mình đang làm gì vậy')).toBe(`Tám tiếng qua Chief chưa ngắt lời lần nào trên máy này. Laptop cần cập nhật Harness. Tin nhắn gần nhất gửi cho Shop lúc 12 giờ trưa là "${REFUNDS}"`)
  })

  it('says their words as all it says: no key, no code', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', `Use ${KEYS[1]![1]} for the cart:\n\`\`\`sh\nexport CART=1\n\`\`\``)
    await pass(60_000)
    await breaksIn('Beta')
    const said = await say('where was I?')
    expect(said).toMatch(/^Before I interrupted at 12:01, your last message was to Shop\. "Use a key for the cart: some code"/)
    expect(said).not.toContain(KEYS[1]![1].slice(-12))
  })

  it('is the same after a restart, from the talk as it was kept', async () => {
    const [, , shop] = agents
    reader.write(shop!, 'person', REFUNDS, { state: 'working' })
    await pass(60_000)
    await breaksIn('Beta')
    const said = await say('where was I?')
    await talk.close()
    await start()
    expect(await say('where was I?')).toBe(said)
  })
})

// The Pro has the words that are sure as a recording ends, and those that it was made out as in all a third of a second later: the same recording,
// told once more. Each of twelve orders went twice by that (2026-12-31).
describe('a recording that was answered is not answered again', () => {
  /** An agent takes an order in [takes] ms, and the same recording is told once more [after] its first words. */
  const twice = async (first: string, then: string, after = 300, takes = 700): Promise<void> => {
    if (!devices.clips.length) { talk.line({ touch: 'talk' }); await pass(50) }
    devices.taking = async () => { await new Promise((done) => setTimeout(done, takes)); return { ok: true } }
    talk.line({ heard: { id: 'r1', text: first, ms: 0 } }); await pass(after)
    talk.line({ heard: { id: 'r1', text: then, ms: 300 } }); await pass(6_000)
  }
  const went = (): Array<[string, string]> => devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text.split('\n\n')[0]!])
  /** The second reader finds that in what stands behind the order: its first or its second way, one of the others, or nothing in time. */
  const finds = async (options: number[] | undefined, ways: Partial<Reading['ways']> = {}): Promise<void> => {
    await talk.close()
    reads = async ({ d, heard }) => { putTo.push([d.question, ...d.options, heard]); return options && { options, ways: { own: 0, later: 0, over: 0, else: 0, ...ways } } }
    await start()
  }
  it.each([
    ['Bảo Site chạy test.', 'À không, bảo Mail.', 'Chạy test.'], ['Bảo Site chạy test.', 'Nhầm, bảo Mail chạy test.', 'Chạy test.'], ['Bảo Site chạy test.', 'thôi, để Mail làm việc đó.', 'Chạy test.'],
    ['Tell Site to run the tests.', 'No wait, Mail.', 'Run the tests.'], ['Tell Site to run the tests.', 'No, tell Mail.', 'Run the tests.'], ['Tell Site to run the tests.', 'I mean Mail.', 'Run the tests.'],
  ])('given to somebody else in the same breath, that one gets the order, and the first is to stop: "%s %s"', async (first, then, order) => {
    await finds([0, 0.99])
    await twice(first, `${first} ${then}`)
    expect(putTo[0]!.slice(1)).toEqual(['Site', 'Mail', then])
    expect(went().map(([who]) => who)).toEqual(['Site', 'Site', 'Mail'])
    expect(went()[1]![1]).toMatch(/^(?:Please stop that|Dừng việc vừa rồi)/)
    expect(went()[2]![1]).toBe(order)
  })
  it('and where nobody reads it, what is an order by its words is the model\'s to pass on, as one of its own', async () => {
    await finds(undefined)
    await twice('Tell Site to run the tests.', 'Tell Site to run the tests. Oh, tell Mail to use the short title.')
    expect(went()).toEqual([['Site', 'Run the tests.']])
    expect(asked.join('\n')).toContain('Oh, tell Mail to use the short title.')
  })
  it('and where they say what that one is to do, it gets that', async () => {
    await finds([0, 0.99])
    await twice('Tell Site to run the tests.', 'Tell Site to run the tests. No, tell Mail to use the short title.')
    expect(went().map(([who]) => who)).toEqual(['Site', 'Site', 'Mail'])
    expect(went()[2]![1]).toBe('Use the short title.')
  })
  it.each([['Thôi, khỏi.', [0, 0.94], {}], ['Khoan đã, để mình nghĩ lại.', [0, 0], { later: 1 }], ['Nhầm, không cần đâu.', [0, 0.04], { over: 0.87 }]] as const)('taken back in words that code does not know, it is stopped, and they hear so: "%s"', async (then, options, ways) => {
    await finds([...options], ways)
    await twice('Bảo Site chạy test.', `Bảo Site chạy test. ${then}`)
    expect(went().map(([, text]) => text)).toEqual(['Chạy test.', 'Dừng việc vừa rồi nhé, đổi ý rồi.'])
    expect(said()).toMatch(/Site/)
    expect(said()).not.toContain('?')
  })
  it.each([['nhưng đừng sửa gì.', [0, 0.82], {}], ['à không, theo tên.', [0, 0.1], { own: 0.9 }], ['à không, theo tên.', [0, 0.6], {}], ['nhưng đừng sửa gì.', undefined, {}], ['như Mail làm.', [0.4, 0.6], {}]] as const)('what is not surely a stop or for somebody else goes on to who has it, in full: "%s"', async (then, options, ways) => {
    await finds(options && [...options], ways)
    await twice('Bảo Site chạy test.', `Bảo Site chạy test, ${then}`)
    expect(went()).toEqual([['Site', 'Chạy test.'], ['Site', `Ý mình là: Chạy test, ${then}`]])
  })
  const said = (): string => devices.clips.map(({ text }) => text).join(' ')

  const NO_NEED = ['Actually, no need.', 'No need.', 'Actually no.', 'Oh, no need for that.', "That's not needed.", "It's not needed any more.", 'No, leave it.', "Don't bother.", "Actually, don't.", 'Not anymore.'], NO_NEED_VI = ['À thôi, khỏi.', 'Khỏi cần.', 'Thôi, không cần nữa.', 'Thôi không.', 'À mà thôi.', 'Không cần làm nữa đâu.']
  const TAKEN = [...NO_NEED.map((then) => ['Tell Site to run the tests.', then, 'Please stop that: I changed my mind.'] as const), ...NO_NEED_VI.map((then) => ['Bảo Site chạy test.', then, 'Dừng việc vừa rồi nhé, đổi ý rồi.'] as const)]
  it.each(TAKEN)('taken back in plain words it is stopped by code, whatever the reader finds or does not: "%s" "%s"', async (first, then, stop) => {
    await finds(undefined)
    await twice(first, `${first} ${then}`)
    expect(went().slice(1)).toEqual([['Site', stop]])
    expect(said()).not.toMatch(/\?|it is with/i)
    expect(putTo).toEqual([])
  })
  it.each(TAKEN.filter(([, then]) => !/^Actually(?: no|, don't)\.|leave it/.test(then)))('and in a recording of its own: "%s" "%s"', async (first, then, stop) => {
    await sure(6)
    expect([await apart(first, then), went().slice(1)]).toEqual([expect.stringMatching(/told Site to stop\.$|nhắn Site dừng lại\.$/), [['Site', stop]]])
  })
  it.each([[2_500, 700], [2_500, 0], [8_000, 0]])('and later than that: %i ms behind the order, taken in %i ms', async (after, takes) => {
    await sure(6)
    await apart('Tell Site to run the tests.', 'Actually, no need.', after, takes)
    expect(went().slice(1)).toEqual([['Site', 'Please stop that: I changed my mind.']])
  })
  it.each([['Tell Site to run the tests.', 'No, leave it.', /Stop Site\?$/], ['Bảo Site chạy test.', 'Thôi, để đó đi.', /Dừng Site nhé\?$/]])('they may mean the thing itself, so they are asked: "%s" "%s"', async (first, then, asks) => {
    await sure(6)
    expect([await apart(first, then), went().slice(1)]).toEqual([expect.stringMatching(asks), []])
  })
  it('to a question before them "No need." is none of that', async () => {
    const [d] = await there('Phone prices')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    await say('No need.')
    expect(went().filter(([, text]) => /stop that/i.test(text))).toEqual([])
  })
  it.each([['Tell Site to run the tests.', 'No, by name.'], ['Tell Site to run the tests.', "On second thoughts, I'd sooner not."], ['Tell Site to run the tests.', 'It is not that important.'], ['Bảo Site chạy test.', 'à không, theo tên.']])('where the reader gives no answer in time nothing is added to it, and they are asked: "%s" "%s"', async (first, then) => {
    await finds(undefined)
    await twice(first, `${first} ${then}`)
    expect(went()).toHaveLength(1)
    expect(devices.clips.at(-1)!.text).toMatch(/\?$/)
  })
  it('and their yes to that has it told', async () => {
    await finds(undefined)
    await twice('Tell Site to run the tests.', 'Tell Site to run the tests. No, by name.')
    await pass(3_000); await say('Yes.')
    expect(went().slice(1)).toEqual([['Site', 'I meant: Run the tests, no, by name.']])
  })
  it.each(['No need to hurry.', 'No need for the old ones.', "It's not needed in Europe.", 'No tax lines.', "Don't change anything.", 'Không cần vội.', 'Không cần phần thuế.'])('and "%s" is no taking back', async (then) => {
    await finds([0.9, 0])
    await twice('Tell Site to run the tests.', `Tell Site to run the tests. ${then}`)
    expect(went().slice(1).map(([, text]) => text)).toEqual([expect.stringMatching(/^(?:I meant|Ý mình là): /)])
  })

  it.each([1, 300, 1_200, 4_000].flatMap((after) => [
    ['Tell Site to run the tests.', 'Tell Site to run the tests.'], ['Tell Site to run the tests.', 'Tell Site to run the tests. Tell Site to run the tests.'], ['Tell Site to run the tests.', 'Tell Site to to run the tests'],
    ['Tell Site to run the tests.', 'Tell Site, to run the tests!'], ['Tell Site to run the tests.', 'Tell Site to run the tests, please.'], ['Bảo Site chạy test.', 'Bảo Site chạy test đi.'], ['Tell Site to run the tests.', ''],
  ].map(([first, then]) => [first!, then!, after] as const)))('"%s", then "%s" %i ms later: it goes once, and nothing is said of the second', async (first, then, after) => {
    await twice(first, then, after)
    expect(went()).toHaveLength(1)
    expect(devices.clips.length).toBeLessThanOrEqual(2)
    expect(said()).not.toMatch(/\?|didn't|chưa/u)
    expect(asked).toEqual([])
  })
  it.each([[1, 700], [300, 700], [300, 0], [1_200, 700], [4_000, 0]])('what it brings behind the first goes once, as what they meant: %i ms later, taken in %i ms', async (after, takes) => {
    await twice('Tell Site to write the post.', "Tell Site to write the post, but don't publish it.", after, takes)
    expect(went()).toEqual([['Site', 'Write the post.'], ['Site', "I meant: Write the post, but don't publish it."]])
  })
  it('and in Vietnamese', async () => {
    await twice('Bảo Site viết bài đó.', 'Bảo Site viết bài đó, nhưng đừng đăng.')
    expect(went()).toEqual([['Site', 'Viết bài đó.'], ['Site', 'Ý mình là: Viết bài đó, nhưng đừng đăng.']])
  })
  it('what was made out otherwise goes once, as what they meant', async () => {
    await twice('Tell Site to paint the door.', 'Tell Site to paint the floor.')
    expect(went().map(([who]) => who)).toEqual(['Site', 'Site'])
    expect(went()[1]![1]).toBe('I meant: Paint the floor.')
  })
  it('and where it was for another agent, that one gets it, and the first is to stop', async () => {
    await twice('Tell Site to run the tests.', 'Tell Mail to run the tests.')
    expect(went()).toEqual([['Site', 'Run the tests.'], ['Site', 'Please stop that: I changed my mind.'], ['Mail', 'Run the tests.']])
  })
  it.each(['No.', 'No, stop.', 'Cancel that.', 'No, never mind.', 'Never mind.'].flatMap((then) => [[then, 40], [then, 300], [then, 2_500]] as const))('a no or a stop in the same breath stops it, and they hear so: "%s", %i ms later', async (then, after) => {
    await twice('Tell Site to run the tests.', `Tell Site to run the tests. ${then}`, after)
    expect(went()).toEqual([['Site', 'Run the tests.'], ['Site', 'Please stop that: I changed my mind.']])
    expect(said()).toMatch(/told Site to stop/)
    expect(said()).not.toMatch(/Nothing sent|\?/)
  })
  it('and where it was for one more agent, that one alone gets it', async () => {
    await twice('Tell Site to run the tests.', 'Tell Site and Mail to run the tests.')
    expect(went()).toEqual([['Site', 'Run the tests.'], ['Mail', 'Run the tests.']])
    expect(said()).not.toContain('?')
  })
  it.each([40, 300, 690, 2_500])('a yes to what Chief read back goes on as it is, and nobody hears that it was not sent: %i ms later', async (after) => {
    talk.line({ touch: 'talk' }); await pass(50)
    await say('Tell Site to pay the invoice from the paper shop.')
    expect(devices.sends).toEqual([])
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(20)
    const from = devices.clips.length
    await twice('Yes.', 'Yes. Yes.', after)
    expect(went()).toEqual([['Site', 'Pay the invoice from the paper shop.']])
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/(?:Sent to|Told|It is with|Done, it is with) Site/)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toMatch(/didn't|again|\?/)
  })
  it('another order in it goes by itself', async () => {
    await twice('Tell Site to run the tests.', 'Tell Site to run the tests. Tell Mail to use the short title.')
    expect(went()).toEqual([['Site', 'Run the tests.'], ['Mail', 'Use the short title.']])
  })
  it('what cannot be taken back is read to them first, also there', async () => {
    await twice('Tell Site to write the post.', 'Tell Site to write the post, and delete the old backups.')
    expect(went()).toHaveLength(1)
    expect(devices.clips.at(-1)!.text).toMatch(/delete the old backups.*\?$/)
  })
  it('before anything went, it takes the place of the first', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    talk.line({ heard: { id: 'r1', text: 'Mail could use the short title', ms: 0 } }); await pass(300)
    talk.line({ heard: { id: 'r1', text: 'Mail could use the short title, but not today', ms: 300 } }); await pass(3_000)
    expect(devices.sends).toEqual([])
    expect(devices.clips.at(-1)!.text).toMatch(/Mail.*short title.*not today.*\?$/)
  })
  it('a yes to an agent that turns out to have a limit goes on to it with that', async () => {
    const [d] = await there('Phone prices')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    talk.line({ heard: { id: 'r1', text: 'Yes.', ms: 0 } }); await pass(300)
    talk.line({ heard: { id: 'r1', text: 'Yes, but not today.', ms: 300 } }); await pass(6_000)
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([d!.agent, d!.agent])
    expect(devices.sends[1]!.text).toMatch(/^I meant: .*not today\.$/)
  })
  it.each(['Yes. Yes.', 'Yes!', 'Yes, please do.', 'Yes, yes, go ahead.'])('one yes to an agent is one, also made out as "%s", and nobody asks whom it was for', async (then) => {
    const [d] = await there('Phone prices')
    talk.line({ touch: 'next', decision: d!.id }); await pass(50)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    talk.line({ heard: { id: 'r1', text: 'Yes.', ms: 0 } }); await pass(300)
    const from = devices.clips.length
    talk.line({ heard: { id: 'r1', text: then, ms: 300 } }); await pass(6_000)
    expect(devices.sends).toHaveLength(1)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toContain('?')
  })
  /** [first] is an order, and [then] a recording of its own whose words end [after] ms behind those of the order. Both are made out in 700 ms, and an agent takes one in [takes] ms. */
  const apart = async (first: string, then: string, after = 300, takes = 700): Promise<string> => {
    if (!devices.clips.length) { talk.line({ touch: 'talk' }); await pass(50) }
    devices.taking = async () => { await new Promise((done) => setTimeout(done, takes)); return { ok: true } }
    const from = devices.clips.length
    talk.line({ heard: { id: 'r1', text: first, ms: 700 } }); await pass(after)
    talk.line({ heard: { id: 'r2', text: then, ms: 700 } }); await pass(9_000)
    return devices.clips.slice(from).map(({ text }) => text).join(' ')
  }
  const sure = async (odds: number | undefined): Promise<void> => { await talk.close(); whom = odds === undefined ? undefined : async () => odds; await start() }
  it.each([
    ...['No, stop.', 'Stop.', 'Stop that.', 'Wait, stop!', 'Please stop it now.', "Stop, don't do that.", "No, stop. Don't."].map((then) => ['Tell Site to run the tests.', then, 'Please stop that: I changed my mind.', /I told Site to stop\.$/] as const),
    ...['Dừng lại.', 'Thôi, dừng lại đi.', 'Không, dừng.', 'Ngừng lại nhé.', 'Dừng lại, đừng làm nữa.'].map((then) => ['Bảo Site chạy test.', then, 'Dừng việc vừa rồi nhé, đổi ý rồi.', /đã nhắn Site dừng lại\.$/] as const),
  ].flatMap(([first, then, stop, says]) => [[300, 0], [300, 700], [300, 3_000], [2_500, 700]].map(([after, takes]) => [first, then, after!, takes!, stop, says] as const)))('a stop in a recording of its own is told to who has the order, and they hear who: "%s" "%s", %i ms behind it, taken in %i ms', async (first, then, after, takes, stop, says) => {
    await sure(6)
    expect(await apart(first, then, after, takes)).toMatch(says)
    expect(went().slice(1)).toEqual([['Site', stop]])
  })
  it('where nobody can say that it is to Chief they are asked, by name, and somebody else\'s stops nothing', async () => {
    await sure(undefined)
    expect(await apart('Tell Site to run the tests.', 'No, stop.', 15_000)).toMatch(/Stop Site\?$/)
    expect(went()).toHaveLength(1)
  })
  it.each(['Yes.', 'Stop.', 'Okay, stop.', 'Stop it.', 'Stop Site.'])('"%s" to "Stop Site?" that the judge takes for the room\'s is asked again, and is no "Nothing sent."', async (then) => {
    let odds: number | undefined
    await talk.close(); whom = async () => odds as number; await start()
    await apart('Tell Site to run the tests.', 'No, stop.', 15_000)
    expect(devices.clips.at(-1)!.text).toMatch(/Stop Site\?$/)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); odds = -3; const from = devices.clips.length
    talk.line({ heard: { id: 'r3', text: then, ms: 300 } }); await pass(6_000)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/Stop Site\?$/)
    expect(went()).toHaveLength(1)
  })
  it.each([-3.7, undefined].flatMap((odds) => ['No, stop.', "Stop, don't do that."].map((then) => [odds, then] as const)))('alone, right behind their order, it needs no judge, who takes a bare stop for the room\'s: %s, "%s"', async (odds, then) => {
    let n = 0
    await talk.close(); whom = async () => (n++ ? odds : 6) as number; await start()
    expect(await apart('Tell Site to run the tests.', then)).toMatch(/I told Site to stop\.$/)
  })
  it.each(['Stop.', 'No, stop.'])('further from an order, "%s" is to what Chief said last, and no agent hears it', async (then) => {
    await sure(6)
    await apart('Tell Site to run the tests.', 'How is Mail?'); await pass(3_000)
    talk.line({ heard: { id: 'r3', text: then, ms: 300 } }); await pass(3_000)
    expect(went()).toHaveLength(1)
  })
  it.each(['Tell Mail to stop.', 'When does it stop?', 'Stop by the shop later.', "No, don't stop.", "Don't. Stop at the shop.", 'Dừng lại ở đâu vậy?', 'It should stop at six.'])('and "%s" takes nothing back', async (then) => {
    await sure(6)
    await apart('Tell Site to run the tests.', then)
    expect(went().filter(([who, text]) => who === 'Site' && /stop that/i.test(text))).toEqual([])
  })
  // Why, how or that it is no must: only a no before it takes the order back.
  const GOES_ON = [
    ['Tell Site to remove the old banner.', "It's not needed any more."], ['Tell Site to turn the old banner off.', "That's no longer needed."], ['Bảo Site gỡ banner cũ đi.', 'Không cần nữa.'],
    ['Tell Site to print the list', 'and leave it there.'], ['Tell Site to print the list.', 'Leave it there.'], ['Bảo Site in danh sách', 'rồi để đó.'], ['Bảo Site in danh sách.', 'Để đó nhé.'],
    ['Tell Site to add a picture', "but it's not necessary."], ['Bảo Site thêm hình', 'nhưng không cần đâu.'], ['Bảo Site chạy test', 'mà thôi.'], ['Bảo Site viết báo cáo.', 'Không cần gửi.'], ['Bảo Site viết báo cáo,', 'khỏi gửi.'], ['Tell Site to run the tests.', 'No need to'],
  ] as const
  it.each(GOES_ON)('it says why, or how: "%s %s"', async (first, then) => {
    await finds([0.9, 0])
    await twice(first, `${first} ${then}`)
    expect(went()).toHaveLength(2)
    expect(went()[1]![1]).toMatch(/^(?:I meant|Ý mình là): /)
  })
  it.each(GOES_ON.map(([first, then]) => [first, then.replace(/^\p{L}/u, (letter) => letter.toUpperCase())] as const))('and in a recording of its own it stops nobody by itself: "%s" "%s"', async (first, then) => {
    await sure(6)
    await apart(first, then)
    expect(went().filter(([, text]) => /stop that|^Dừng/i.test(text))).toEqual([])
  })
  it('nor does it behind a yes to an agent that asks whether to take something away', async () => {
    await finds([0.9, 0])
    const d = waits('Old banner', { question: 'Hide the old banner?', spoken: 'The old banner is still there. Shall I hide it?', options: ['Yes, hide it', 'No, keep it'] })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    await twice('Yes.', "Yes. It's not needed any more.")
    expect(went().filter(([, text]) => /stop that/i.test(text))).toEqual([])
    expect(went()).not.toHaveLength(0)
  })
  it.each([['Tell Site to remove the old banner.', 'Actually, no need.'], ['Tell Site to remove the old banner.', "No, that's not needed."], ['Bảo Site gỡ banner cũ đi.', 'Thôi, không cần nữa.'], ['Tell Site to run the tests.', "There's no need."], ['Tell Site to run the tests.', "It isn't needed."], ['Tell Site to run the tests.', "You don't have to."], ['Tell Site to run the tests.', 'No need to do that.'], ['Bảo Site chạy test.', 'Không cần thiết nữa.'], ['Bảo Site chạy test.', 'Thôi khỏi luôn.'], ['Bảo Site chạy test.', 'Thôi, không cần đâu em.']])('these take it back: "%s" "%s"', async (first, then) => {
    await sure(6)
    await apart(first, then)
    expect(went().slice(1)).toEqual([['Site', expect.stringMatching(/^(?:Please stop that|Dừng việc vừa rồi)/)]])
  })
  it('Chief has asked them something behind the order: "No need." is to that', async () => {
    await sure(6)
    talk.line({ touch: 'talk' }); await pass(50)
    mind = () => '<say>[calm] Sent to Site. Do you want to hear when it is done?</say>'
    talk.line({ heard: { id: 'r1', text: 'Tell Site to run the tests. How long will that take?', ms: 700 } }); await pass(6_000)
    expect(said()).toMatch(/\?$/)
    const from = devices.clips.length
    talk.line({ heard: { id: 'r2', text: 'No need.', ms: 700 } }); await pass(6_000)
    expect(went().filter(([, text]) => /stop that/i.test(text))).toEqual([])
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toMatch(/Stop Site/)
  })
  it('somebody else has just asked them something: "No need." is to that one', async () => {
    await talk.close(); whom = async ({ heard }) => (/coffee|^No need/.test(heard) ? -5 : 6); await start()
    talk.line({ touch: 'talk' }); await pass(50)
    talk.line({ heard: { id: 'r1', text: 'Tell Site to run the tests.', ms: 700 } }); await pass(3_000)
    talk.line({ heard: { id: 'x1', text: 'Shall I bring you a coffee from downstairs?', ms: 700 } }); await pass(1_000)
    const from = devices.clips.length
    talk.line({ heard: { id: 'r2', text: 'No need.', ms: 700 } }); await pass(6_000)
    expect([went(), devices.clips.length]).toEqual([[['Site', 'Run the tests.']], from])
  })
  it('the same words in a recording of their own are said anew', async () => {
    await twice('Tell Site to run the tests.', 'Tell Site to run the tests.', 300, 0)
    await pass(60_000)
    talk.line({ heard: { id: 'r2', text: 'Tell Site to run the tests again.', ms: 300 } }); await pass(3_000)
    expect(went()).toHaveLength(2)
  })
})
