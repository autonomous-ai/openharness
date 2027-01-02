/** What only the model can answer is asked of it at once: as they pause for half a second, when that may be all they say, and beside the question whose
 *  words they are. Nothing is said or done on it before all else is known. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, dir: string, site: ChiefAgent
let steps: Map<string, Step>, asked: string[], stopped: number, logged: string[]
/** The model writes when it is let to, a sentence and all of it. */
let write: (words: string) => void, begin: (words: string) => void, calls: () => void
/** How sure the model is that they spoke to Chief: told when it is let to. Nobody is asked while there is none. */
let whose: ((odds: number) => void) | undefined, judged: string[], isJudged: boolean
/** What they say while it is quiet ends that. */
let isQuietOver: boolean
/** Whether an order is in what they said, by the judge of that. */
let isOrder: boolean
/** What that judge was asked, and its answer, which is there at once or when it is let to. */
let ordersAsked: string[], answers: (() => void)[] | undefined
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
/** What the file of the talk holds: another Chief reads it. */
const kept = (): string[] => { const all: string[] = []; new Book(dir).news('talk', (line) => { all.push(`${String(line.heard)} / ${String(line.said)}`) }); return all }

beforeEach(async () => {
  dir = folder()
  const book = new Book(dir)
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  reader.add('Docs')
  steps = new Map()
  asked = []
  logged = []
  stopped = 0
  judged = []
  isJudged = false
  isQuietOver = false
  isOrder = false
  ordersAsked = []
  answers = undefined
  whose = undefined
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, trace })
  const session: Session = {
    ask: (text, { signal, onText, onCalls } = { timeoutMs: 1 }) => new Promise((done, failed) => {
      asked.push(text)
      calls = () => onCalls?.({ all: [{ name: 'tell', input: {} }], whole: Promise.resolve(), begun: 0 })
      begin = (words) => onText?.(`<say>${words}`, false)
      write = (words) => done({ text: `<say>${words}</say>`, tokens: 1, run: { out: `<say>${words}</say>`, ms: 1 } })
      signal?.addEventListener('abort', () => { stopped++; failed(new SessionFailed('cancelled', true)) })
    }),
    close: async () => {},
  }
  const whom = ({ heard }: { heard: string }): Promise<number | undefined> => { judged.push(heard); return isJudged ? new Promise((tell) => { whose = tell }) : Promise.resolve(undefined) }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logged.push(line) }, trace, whom, isQuietOver: () => Promise.resolve(isQuietOver), orders: ({ heard }) => { ordersAsked.push(heard); return new Promise((done) => { if (answers) answers.push(() => { done(isOrder) }); else done(isOrder) }) } })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const beta = (): Decision => decisions.add({
  kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: ['All 31 checks pass.'], spoken: 'The beta is ready. Open it tonight?', pick: 1, why: 'x', yes: 0, no: 1,
})
const tap = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await devices.says() }

// Three orders of twelve went to the one that had a question open, and each was thought about only once the microphone was shut (2027-01-01).
it.each(['Tell Site to suggest a name for a pear turnover.', 'Tell it to fix the footer as well.', 'Tell Site that the footer is wrong.', 'Tell Docs to draft a slogan for a peach crumble.'])('an order is thought about at their pause, though one that it is for has a question open: "%s"', async (words) => {
  isOrder = true
  await tap(beta())
  const sent = devices.clips.length
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(asked).toHaveLength(1)
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  // The same one, neither stopped nor asked again, and nothing is said of it yet.
  expect([asked.length, stopped, devices.clips.length]).toEqual([1, 0, sent])
})
it.each(['Tell me more.', 'Give me a minute.', 'Give me time to think.', 'Tell me the question again.', 'Nói lại câu hỏi đi.'])('nor does the microphone wait for the model where code has what they want: "%s"', async (words) => {
  await tap(beta())
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect([asked, devices.readies.map(([id]) => id)]).toEqual([[], ['v1']])
})
it.each(['Tell him no.', 'Tell it not yet.'])('"%s" is the answer to what stands there: code has it, and no model is asked', async (words) => {
  await tap(beta())
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect(asked).toEqual([])
})

// Code has the view that was written as the question was opened, and no more: what else was asked of it was thought about 1.9 s after their last word (2027-01-01).
it.each(['Which one did you recommend earlier?', 'Would you recommend that to Docs as well?'])('"%s" asks for more than the view that code has: the model is asked at their pause', async (words) => {
  await tap(beta())
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(asked).toHaveLength(1)
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect([asked.length, stopped]).toEqual([1, 0])
})
it.each(['Which one do you recommend?', 'What would you do?'])('"%s" is answered by code, and no model is asked', async (words) => {
  await tap(beta())
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect(asked).toEqual([])
})
// Asked only once the microphone was shut, that judge had 0.3 s for what takes it 0.35 in the middle: 9 of 16 came too late (2026-12-31).
it.each([['Site can update the packages.', 'Shall I tell Site'], ['Nobody renames files this week.', 'rule']])('whether "%s" is an order is asked at their pause, once, and its answer counts when they are through', async (words, _) => {
  isOrder = true
  answers = []
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(ordersAsked).toEqual([words])
  for (const answer of answers) answer()
  answers = undefined
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect(ordersAsked).toEqual([words])
  // It is one: the model has it to send, and code neither asks back nor keeps it as a rule of its own.
  expect(asked).toHaveLength(1)
  expect(devices.clips).toEqual([])
})
it('and where they went on, what they say then is asked anew', async () => {
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: 'Site can update the packages.' } })
  await settle()
  talk.line({ speaking: true })
  talk.line({ heard: { id: 'v1', text: 'Site can update the packages if Docs is done.', ms: 300 } })
  await settle()
  expect(ordersAsked.at(-1)).toBe('Site can update the packages if Docs is done.')
})

// Marked as an order meanwhile it was no longer what had been asked: the model was stopped in the middle of its tell, asked anew, and told to do nothing more for it (2026-12-31).
it.each(['Emojis are out for Site.', 'Site keeps the round corners, and how is Docs?'])('that the judge finds an order in it changes nothing of what is asked: "%s"', async (words) => {
  isOrder = true
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(asked).toHaveLength(1)
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect([asked.length, stopped]).toEqual([1, 0])
})

it('a question is asked of the model at once, and its answer is said once it was all they said', async () => {
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  expect(asked).toHaveLength(1)
  write('Site is live since ten.')
  await settle()
  expect([devices.clips, kept()]).toEqual([[], []])
  expect([...steps.values()].find((one) => one.kind === 'talk')).toMatchObject({ early: 'begun' })
  talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 300 } })
  await settle()
  expect(kept()).toEqual(['How is Site? / Site is live since ten.'])
  expect(asked).toHaveLength(1)
  expect(devices.clips).toMatchObject([{ text: 'Site is live since ten.', answers: 'v1' }])
  expect([...steps.values()].find((one) => one.kind === 'talk')).toMatchObject({ early: 'stood' })
  expect([...steps.values()].map((one) => one.title)).toContain('They said: How is Site?')
})

// The microphone waited for the model, whose answer nobody needed, and the voice was made once it had shut: 4.5 to 5.8 s to the first sound in four of 33 (2026-12-31).
it.each([
  ['how long they have', 'How long do I have to decide?'], ['who moved that', 'Who changed that deadline?'], ['what was told', 'What did you just tell Docs?'],
])('what code knows itself is known at their pause, and its voice is made: %s', async (_, words) => {
  await tap(beta())
  const { made, readies } = devices
  made.length = readies.length = 0
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(readies).toEqual([['v1', false]])
  const [voice] = made
  answers = undefined
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  const { text } = await devices.says()
  expect(voice).toBeTruthy()
  expect(text.startsWith(voice!)).toBe(true)
})
it.each([
  ["I'm leaning towards closed, but don't tell Site yet.", ["I won't tell Site yet."]],
  // Of another than the one that asks, or with an answer beside it, code says something else.
  ["Don't tell Docs yet.", []], ["Yes, open it, but don't tell Site yet.", []], ["Don't tell Site yet, tell Docs to wait.", []],
])('and that something is not to be told yet: "%s"', async (words, voices) => {
  await tap(beta())
  devices.made.length = devices.readies.length = 0
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(devices.made).toEqual(voices)
  if (voices.length) expect(devices.readies).toEqual([['v1', false]])
})

// The microphone stayed open for a model until 3 s, and code had the question all along (2027-01-01).
it.each(['Read me the question from Site.', 'What does Site want from me?'])('a question that code reads out waits for no model: "%s"', async (words) => {
  beta(); devices.readies.length = 0
  talk.line({ speaking: true }); talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect([asked, devices.readies.map(([id]) => id)]).toEqual([[], ['v1']])
  answers = undefined
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  expect((await devices.says()).text).toContain('Open it tonight?'); expect(asked).toEqual([])
})
it.each(['What did I decide about the price list?', 'How far is Site?', 'What does Site need from me?'])('"%s" is asked as early, as code finds nothing on it', async (words) => {
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(asked).toHaveLength(1)
  write('Site is at the third page.')
  await settle()
  talk.line({ heard: { id: 'v1', text: words, ms: 300 } })
  await settle()
  expect([asked.length, stopped, devices.clips.map(({ text }) => text)]).toEqual([1, 0, ['Site is at the third page.']])
})

it.each([['Tell Docs to use the smaller logo.', 1], ['Tell them yes.', 0]])('with a question before them "%s" is thought about from the pause on only where another agent is to get it', async (words, times) => {
  await tap(beta())
  talk.line({ perhaps: { id: 'v1', text: words } })
  await settle()
  expect(asked).toHaveLength(times)
})

it('what they decided is said by code where it stands there, and no model is asked', async () => {
  const d = beta()
  decisions.called(d.id, { call: 0, words: 'Yes, open it', sent: [{ agent: site.id, ok: true }] })
  talk.line({ perhaps: { id: 'v1', text: 'What did I decide?' } })
  await settle()
  talk.line({ heard: { id: 'v1', text: 'What did I decide?', ms: 300 } })
  await settle()
  expect([asked, devices.clips.map(({ text }) => text)]).toEqual([[], [expect.stringContaining('open it')]])
})

it('also when they are done before the model is', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  talk.line({ heard: { id: 'v1', text: 'how is Site' } })
  await settle()
  write('Site is live since ten.')
  expect(await devices.says()).toMatchObject({ text: 'Site is live since ten.', answers: 'v1' })
  expect(asked).toHaveLength(1)
  await settle()
  expect(kept()).toEqual(['how is Site / Site is live since ten.'])
})

it('what they were asked is still what they were asked when they go on', async () => {
  const d = beta()
  await tap(d)
  const before = kept()
  for (const goesOn of [() => talk.line({ speaking: true }), () => talk.line({ heard: { id: 'v9', text: 'uh' } }), () => talk.line({ touch: 'stop' })]) {
    const was = stopped
    talk.line({ perhaps: { id: 'v2', text: 'how many checks did it pass' } })
    await settle()
    goesOn()
    await settle()
    expect(stopped).toBe(was + 1)
    expect(kept()).toEqual(before)
    expect([...steps.values()].findLast((one) => one.kind === 'talk')).toMatchObject({ early: 'dropped' })
  }
  talk.line({ heard: { id: 'v3', text: 'yes' } })
  await settle()
  expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(/^Yes, open it\n/) }])
})

it('"yes" at a pause is nothing yet: it may go on "but not in Europe"', async () => {
  await tap(beta())
  for (const words of ['yes', 'okay do that', 'tell Docs to wait', 'later', 'the docs one, use topics', "that's all"]) { talk.line({ perhaps: { id: words, text: words } }); await settle() }
  expect([devices.clips.length, devices.sends, decisions.open().length]).toEqual([1, [], 1])
  talk.line({ heard: { id: 'v1', text: 'yes, but not in Europe' } })
  await settle()
  expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^yes, but not in Europe\n/) }])
})

it('and a model that wants to send on it is refused', async () => {
  await tap(beta())
  talk.line({ perhaps: { id: 'v1', text: 'how many checks did it pass' } })
  await settle()
  expect(await delivery.decide(talk.turn(), { decision: decisions.open()[0].id, option: 'Yes, open it', words: 'how many checks did it pass' })).toMatchObject({ ok: false, why: expect.stringContaining('not finished') })
  expect(await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait.', words: 'how many checks did it pass' })).toMatchObject({ ok: false })
  expect(devices.sends).toEqual([])
})

it('what wants a tool is thought about from the pause on, and done once it was all they said', async () => {
  const d = beta()
  await tap(d)
  talk.line({ perhaps: { id: 'v1', text: 'could you keep it closed' } })
  await settle()
  expect(asked).toHaveLength(1)
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: false })
  const { mayAct } = talk.turn()!
  let may: boolean | undefined
  void mayAct!.then((is) => { may = is })
  await settle()
  expect(may).toBeUndefined()
  talk.line({ heard: { id: 'v1', text: 'Could you keep it closed?' } })
  await settle()
  expect([asked.length, may]).toEqual([1, true])
  expect(await delivery.decide(talk.turn(), { decision: d.id, option: 'Keep it closed', words: 'keep it closed' })).toMatchObject({ ok: true })
})

it('other words than those of the pause are asked anew', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  await settle()
  talk.line({ heard: { id: 'v1', text: 'how is Docs' } })
  await settle()
  expect([asked.length, stopped]).toEqual([2, 1])
  write('Docs is done.')
  expect(await devices.says()).toMatchObject({ text: 'Docs is done.' })
  await settle()
  expect(kept()).toEqual(['how is Docs / Docs is done.'])
})

it.each(['Chief, who are you?', 'Chief, what can you do?', 'Chief, are you always listening?', 'Chief, how do I use this?', 'who are you?', 'are you always listening?'])('what code has the answer to is said by code, however they paused before it was over: "%s"', async (words) => {
  for (const pauses of [false, true]) {
    devices.clips.length = 0
    talk.line({ touch: 'talk' })
    if (pauses) talk.line({ perhaps: { id: `p${words}${pauses}`, text: words } })
    await settle()
    if (asked.length) write('I am a model, and I make this up.')
    await settle()
    expect(devices.clips).toEqual([])
    talk.line({ heard: { id: `p${words}${pauses}`, text: words, ms: 300 } })
    await settle()
    expect(devices.clips).toHaveLength(1)
    expect(devices.clips[0]!.text).not.toMatch(/make this up/)
    talk.line({ over: 'end' })
    await settle()
  }
})

const news = async (): Promise<void> => {
  talk.line({ touch: 'talk' })
  talk.line({ heard: { id: 'v0', text: 'how is Site', ms: 200 } })
  await settle()
  write('Site is live since ten.')
  await settle()
  devices.clips.length = asked.length = judged.length = 0
  isJudged = true
}
const OPEN = 'and how many people came to the shop today'

it.each([['at a pause', true], ['once they are done', false]])('whose words they are is asked beside the answer to them, and nothing is said before that is known: %s', async (_, pauses) => {
  await news()
  if (pauses) talk.line({ perhaps: { id: 'v1', text: OPEN } })
  else talk.line({ heard: { id: 'v1', text: OPEN, ms: 200 } })
  await settle()
  expect([asked.length, judged]).toEqual([1, [OPEN]])
  const said = devices.pieces.length
  begin('Forty people came. Ten')
  await settle()
  if (pauses) talk.line({ heard: { id: 'v1', text: OPEN, ms: 200 } })
  await settle()
  expect([devices.clips, devices.pieces.length]).toEqual([[], said])
  whose!(4)
  await settle()
  // The first of it is said at once, though the model is not done.
  expect(devices.pieces.at(-1)).toMatchObject({ text: 'Forty people came.', answers: 'v1', more: true })
  write('Forty people came. Ten more than yesterday.')
  await settle()
  expect([asked.length, judged.length]).toEqual([1, 1])
  expect(kept().at(-1)).toBe(`${OPEN} / Forty people came. Ten more than yesterday.`)
})

it('how many decisions wait comes first, also where the model had written before they were done', async () => {
  beta()
  talk.line({ perhaps: { id: 'v1', text: 'what is going on' } })
  await settle()
  begin('Docs is on the guide. It')
  await settle()
  expect(devices.pieces).toEqual([])
  talk.line({ heard: { id: 'v1', text: 'What is going on?', ms: 200 } })
  await settle()
  expect(devices.pieces.map((one) => one.text).join(' ')).toMatch(/^\S.*waits? for you.*Docs is on the guide\.$/i)
})

it('who goes on before the model was asked leaves nothing with it', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'how is Site' } })
  talk.line({ speaking: true })
  await settle()
  talk.line({ heard: { id: 'v2', text: 'how is Docs' } })
  await settle()
  expect(asked).toHaveLength(1)
  expect(asked[0]).not.toContain('Nobody heard')
})

it('what was somebody else\'s has no answer, and the model is told so before it hears of anything else', async () => {
  await news()
  talk.line({ heard: { id: 'v1', text: OPEN, ms: 200 } })
  await settle()
  begin('Forty people came. Ten')
  whose!(-12)
  await settle()
  expect([devices.clips, stopped]).toEqual([[], 1])
  expect([...steps.values()].findLast((one) => one.kind === 'talk')).toMatchObject({ early: 'dropped' })
  talk.line({ heard: { id: 'v2', text: 'how is Docs', ms: 200 } })
  await settle()
  whose!(4)
  await settle()
  expect(asked.at(-1)).toContain(`Nobody heard what you wrote to "${OPEN}"`)
  talk.line({ heard: { id: 'v3', text: 'how is Site', ms: 200 } })
  await settle()
  whose!(4)
  await settle()
  expect(asked.at(-1)).not.toContain('Nobody heard what you wrote to "and how many')
})

/** The microphone stays open until Chief has what comes next, as on a phone (2026-12-30). */
describe('it says when it has what comes next', () => {
  const pauses = async (id: string, text: string, more = {}): Promise<void> => { talk.line({ perhaps: { id, text, ...more } }); await settle() }
  it.each<[string, () => void]>([['its first sentence', () => begin('Site is live. It')], ['a tool it calls', () => calls()], ['all of it, though it says nothing', () => write('')]])('with %s, once', async (_, comes) => {
    await pauses('v1', 'Tell Docs to use the short title')
    begin('Site is')
    expect([asked.length, devices.readies]).toEqual([1, []])
    comes()
    comes()
    await settle()
    expect([devices.readies, devices.sends, devices.clips]).toEqual([[['v1', false]], [], []])
  })
  // The first whole sentence came 0.15 to 0.44 s behind the first word, and the microphone stayed open for it (2027-01-02).
  it.each<[string, string, boolean]>([
    ['How is Site?', '[calm] Site', true], ['How is Site', 'Si', true], ['How is Site?', '[ca', false], ['How is Site?', '[calm] ', false], ['How is Site?', '', false],
    ['Tell Docs to use the short title', 'Docs', false], ['Can you tell Docs to use the short title?', 'Docs', false], ['Could Docs use the short title?', 'Docs', false], ['Why is Docs so slow today?', 'It', true],
  ])('of "%s" with %j written: %s', async (words, soFar, is) => {
    await pauses('v1', words)
    expect([asked.length, devices.readies]).toEqual([1, []])
    begin(soFar)
    begin(soFar)
    await settle()
    expect([devices.readies, devices.sends, devices.clips]).toEqual([is ? [['v1', false]] : [], [], []])
  })
  // The devices tell a question as it was at the pause, and wait for no last words (chiefPro.ts, `ended`).
  it.each<[string, boolean]>([
    ['How is Site?', true], ['How is Site', true], ['Tell Docs to use the short title', false], ['Can you tell Docs to use the short title?', false], ['Could Docs use the short title?', false],
    ['Yes, can you do that?', false], ['yes', false], ['Site is late', false],
  ])('and that it is a question, with no order and no yes in it: "%s", %s', async (words, is) => {
    await pauses('v1', words)
    begin('Site is live. It')
    await settle()
    expect([devices.readies.length, devices.asks]).toEqual([1, is ? [['v1', true]] : []])
  })
  it('but not where its answer calls a tool, by which something may go: before its first word, or behind it', async () => {
    await pauses('v1', 'How is Site?')
    calls(); begin('Site is live. It')
    await settle()
    expect([devices.readies.length, devices.asks]).toEqual([1, []])
    talk.line({ speaking: true })
    await pauses('v2', 'How is Docs?')
    begin('Docs'); calls(); calls(); begin('Docs is quiet. It')
    await settle()
    expect(devices.asks).toEqual([['v2', true], ['v2', false]])
  })
  it('nor does it wait for the last words where its answer is all there before the microphone is shut', async () => {
    await pauses('v1', 'How is Site?')
    begin('Site is live. It')
    write('Site is live. It sleeps.')
    await settle()
    expect([devices.readies, devices.asks]).toEqual([[['v1', false]], [['v1', true]]])
  })
  // A tool called in the quarter of a second before the last words are in had gone by words that were others (2027-01-02).
  it.each<[string, () => void, boolean]>([
    ['and goes once they are the same', () => talk.line({ sure: { id: 'v1' } }), true], ['and not where they are others', () => talk.line({ heard: { id: 'v1', text: 'How is Docs?', ms: 60 } }), false],
    ['and goes where they bring nothing more', () => talk.line({ heard: { id: 'v1', text: 'How is Site? How is Site?', ms: 60 } }), true], ['nor where nothing is made out after all', () => talk.line({ heard: { id: 'v1', text: '', ms: 60 } }), false], ['nor where they speak on', () => { talk.line({ speaking: true }); talk.line({ heard: { id: 'v2', text: 'And how is Docs?', ms: 60 } }) }, false],
  ])('a tool that it calls behind the shut microphone waits for the last words, %s', async (_, then, goes) => {
    await pauses('v1', 'How is Site?')
    begin('Let me ask')
    talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 0, mayChange: true } })
    await settle()
    calls()
    let may: boolean | undefined
    void talk.turn()!.mayAct!.then((is) => { may = is })
    await new Promise((done) => setTimeout(done, 60))
    expect(may).toBeUndefined()
    then()
    await settle()
    expect(may).toBe(goes)
  })
  it('and so does one of an answer that is asked for only then', async () => {
    talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 0, mayChange: true } })
    await settle()
    calls()
    let may: boolean | undefined
    void talk.turn()!.mayAct!.then((is) => { may = is })
    await settle()
    expect(may).toBeUndefined()
    talk.line({ sure: { id: 'v1' } })
    await settle()
    expect(may).toBe(true)
  })
  // Two answers of eighteen were thought about anew for their last word, and no log said so (2027-01-02).
  it.each<[string, string, string, string]>([
    ['the same', 'How is Site?', 'How is Site?', 'stood words=3 other=0'],
    ['the same but for marks and big letters', 'how is site', 'How is Site?', 'stood words=3 other=0'],
    ['their last word another', 'When does the first train live?', 'When does the first train leave?', 'dropped words=6 other=1 the last'],
    ['one letter more', 'How are the page?', 'How are the pages?', 'dropped words=4 other=1 the last'],
    ['a word within', 'How is the red page?', 'How is the read page?', 'dropped words=5 other=1'],
    ['more behind them', 'How is the page?', 'How is the page and the label?', 'dropped words=7 other=3'],
  ])('the log says in numbers what became of it, the last words being %s', async (_, paused, last, says) => {
    await pauses('v1', paused)
    begin('It is')
    talk.line({ heard: { id: 'v1', text: last, ms: 60 } })
    await settle()
    write('It is fine.')
    await settle()
    expect(logged.filter((line) => line.includes('at their pause'))).toEqual([`talk: begun at their pause · ${says}`])
    expect(asked).toHaveLength(says.startsWith('stood') ? 1 : 2)
  })
  it('and so it does where they were told as they were at the pause, and the last ones were others', async () => {
    await pauses('v1', 'How is Site?')
    begin('Site is live. It')
    talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 0, mayChange: true } })
    await settle()
    talk.line({ heard: { id: 'v1', text: 'How is Docs?', ms: 60 } })
    await settle()
    expect(logged.filter((line) => line.includes('at their pause'))).toEqual(['stood words=3 other=0', 'dropped words=3 other=1 the last'].map((says) => `talk: begun at their pause · ${says}`))
  })
  // What was begun while it was quiet was written as such.
  it('and that the words were the same, where something else had changed', async () => {
    talk.line({ heard: { id: 'v0', text: 'Be quiet until Monday at eight.', ms: 60 } })
    await settle()
    isQuietOver = true
    await pauses('v1', 'How is Site?')
    begin('It is')
    talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 60 } })
    await settle()
    expect(logged.filter((line) => line.includes('at their pause'))).toEqual(['talk: begun at their pause · dropped words=3 other=0'])
    expect(asked).toHaveLength(2)
  })
  it('where its last words are others, the answer begun is dropped, and it is thought about anew', async () => {
    await pauses('v1', 'How is Site?')
    begin('Site is live. It')
    talk.line({ heard: { id: 'v1', text: 'How is Site?', ms: 0 } })
    await settle()
    await new Promise((done) => setTimeout(done, 60))
    talk.line({ heard: { id: 'v1', text: 'How is Docs?', ms: 60 } })
    await settle()
    expect([asked.length, stopped, asked.at(-1)]).toEqual([2, 1, expect.stringContaining('How is Docs?')])
    write('Docs is quiet.')
    await settle()
    expect(devices.clips.at(-1)!.text).toBe('Docs is quiet.')
    expect(kept()).toEqual(['How is Docs? / Docs is quiet.'])
  })
  it('and where they go on behind that first word, what was written is dropped, and nobody hears it', async () => {
    await pauses('v1', 'How is Site?')
    const { mayAct } = talk.turn()!
    begin('Site')
    await settle()
    expect(devices.readies).toEqual([['v1', false]])
    talk.line({ speaking: true })
    begin('Site is live. It')
    await settle()
    expect([stopped, await mayAct, devices.clips]).toEqual([1, false, []])
    await pauses('v2', 'How is Site? And how is Docs?')
    begin('Both')
    await settle()
    expect([asked.length, devices.readies, devices.clips]).toEqual([2, [['v1', false], ['v2', false]], []])
  })
  it.each(['yes', 'Yes, open it.', 'no', 'keep it closed'])('at once with "%s" to its question, which need not wait', async (words) => {
    await tap(beta())
    await pauses('v1', words)
    expect([asked, devices.readies]).toEqual([[], [['v1', true]]])
  })
  it.each(['what waits?', 'thanks', 'uh'])('at once where code has the answer, or nobody needs one: "%s"', async (words) => {
    await pauses('v1', words)
    expect([asked, devices.readies]).toEqual([[], [['v1', false]]])
  })
  it('never for what they went on from', async () => {
    await pauses('v1', 'Tell Docs to use the short title')
    const { mayAct } = talk.turn()!
    talk.line({ speaking: true })
    begin('Docs has it. It')
    await settle()
    expect([devices.readies, stopped, await mayAct]).toEqual([[], 1, false])
    await pauses('v2', 'Tell Docs to use the short title, and the blue one')
    calls()
    expect([asked.length, devices.readies]).toEqual([2, [['v2', false]]])
  })
  it('what was thought of a question that was answered meanwhile at another computer is thought about anew', async () => {
    const d = beta()
    await tap(d)
    await pauses('v1', 'could you keep it closed')
    const { mayAct } = talk.turn()!
    decisions.close(d.id, 'typed', { words: 'Yes, open it' })
    talk.line({ heard: { id: 'v1', text: 'could you keep it closed', ms: 100 } })
    await settle()
    expect([await mayAct, devices.sends]).toEqual([false, []])
  })
  it('several sentences are one turn, and the model answers all of it', async () => {
    for (const text of ['Tell Docs to use the short title', 'Tell Docs to use the short title. Make it bold']) { await pauses(text, text); talk.line({ speaking: true }) }
    await pauses('v3', 'Tell Docs to use the short title. Make it bold. And keep the date')
    talk.line({ heard: { id: 'v3', text: 'Tell Docs to use the short title. Make it bold. And keep the date.', ms: 100 } })
    await settle()
    expect([asked.length, stopped, asked.at(-1)]).toEqual([3, 2, expect.stringContaining('They said: "Tell Docs to use the short title. Make it bold. And keep the date')])
  })
  it('late in the talk it tells that words are the room\'s, and nothing where they may be theirs', async () => {
    await news()
    await pauses('v1', OPEN)
    whose!(-12)
    await settle()
    expect(devices.rooms).toEqual([])
    talk.line({ speaking: true })
    await pauses('v2', `${OPEN} then`, { late: true })
    whose!(4)
    await settle()
    expect(devices.rooms).toEqual([])
    talk.line({ speaking: true })
    await pauses('v3', `${OPEN} or yesterday`, { late: true })
    whose!(-12)
    await settle()
    expect(devices.rooms).toEqual(['v3'])
  })
})
it.each([['And how is Site?', 4], ['Um, so how is Site, please?', 16], ['How is Site?', 0]])('what they said is written down whole, and how much of it only leads up to the rest: "%s"', async (words, n) => {
  talk.line({ heard: { id: 'v7', text: words } })
  await devices.until(() => devices.clips.length > 0)
  const step = [...steps.values()].find((one) => one.title.startsWith('They said'))!
  expect([step.title, step.in]).toEqual([`They said: ${words}`, words])
  expect(step.code?.find((one) => one.includes('letters')) ?? '').toMatch(n ? new RegExp(`^${n} letters around it`) : /^$/)
})
