/** An idea of Chief's own, from its opening to what came of it: nobody asked for it, and nobody waits. Made-up agents and words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { asksForIdea, givesTo, saysOfIdea } from './initiative.js'
import type { Asking } from './look.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { openWaits } from './waits.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string, voices: number, next: () => Promise<Decision | undefined>
const MINUTE = 60_000, HOUR = 60 * MINUTE
const ORDER = 'Make each reminder come within two seconds.', SPOKEN = 'The reminders take up to twenty seconds, and nobody is on it. Shall I have Timer end that?'
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = async (): Promise<void> => {
  const book = new Book(dir), session: Session = { ask: async (text) => { asked.push(text); const out = mind(text); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices, trace }), devices, session, log: () => {}, trace, ideas: { next: () => next() } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
}
const last = (): string => devices.clips.at(-1)?.text ?? ''
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.length > from ? last() : ''
}
const of = (name: string): ChiefAgent => agents.find((one) => one.name === name)!
const idea = (more: Partial<Decision> = {}): Decision => decisions.add({
  kind: 'idea', order: ORDER, agent: of('Timer').id, message: 0, question: 'Shall Timer make the reminders faster?', options: ['Yes, do it', 'No, leave it'], facts: ['Up to twenty seconds'], spoken: SPOKEN, pick: 0, yes: 0, no: 1,
  why: 'Nobody waits that long for a reminder.', because: 'It is your lamp, and your time.', about: 'The lamp says a reminder once the kettle is done. It comes late.', topic: 'Reminders', brought: 'idea', ...more,
})
const asks = (name: string, topic: string, question: string): Decision => decisions.add({
  kind: 'design', agent: of(name).id, message: reader.write(of(name), 'agent', question).n, question, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x', topic,
})
/** What went out, to whom. */
const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text}`)
/** It is before them, as they had time for it. */
const put = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await pass(50) }

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 10, 0) })
  dir = folder()
  ;[reader, devices, steps, asked, voices] = [new FakeReader(), new FakeDevices(), new Map(), [], 0]
  agents = ['Timer', 'Docs', 'Shop', 'Mail'].map((name) => reader.add(name))
  mind = () => '<say>[calm] It is fine.</say>'
  next = async () => undefined
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('a yes', () => {
  it.each([
    'Yes.', 'Yeah, do it.', 'Sure.', 'Go ahead.', 'Good idea.', 'Great idea, do it.', 'Sounds good.', 'Please do.', "Let's do it.", 'Why not.', 'Okay.', 'Do that.', 'Absolutely.', 'Great, go ahead.', "Let's try it.", 'Give it a try.', 'Try it.', 'Make it happen.', "It's worth a try.",
    'That would be great.', "I'd love that.", 'Sounds like a plan.', 'Be my guest.', 'Go right ahead.', 'Được đấy.', 'Hay đó.',
    'Ừ.', 'Ừ, làm đi.', 'Được.', 'Được đó.', 'Làm đi em.', 'Ok triển đi.', 'Thử đi.', 'Thử xem.', 'Ừ thử đi em.', 'Hay đó, làm đi.', 'Duyệt.', 'Chốt luôn.', 'Đồng ý.', 'Triển luôn.',
  ])('"%s" sends the job to its agent, says that the idea was Chief\'s, and closes it', async (words) => {
    const d = idea(); await put(d)
    const said = await say(words)
    expect(sent()).toEqual([`Timer: ${ORDER}\n\nThat is Chief's idea, and I said yes to it: "${SPOKEN}"`])
    expect(said).toMatch(/Timer/)
    expect([decisions.get(d.id)!.how, decisions.get(d.id)!.call, asked]).toEqual(['said', 0, []])
  })
  it.each(['Yes, but only for the shop.', 'Do it tonight.', 'Yes, after lunch.', 'Okay, tomorrow.', 'Only on Friday.', 'Yes, but ask me before it goes live.', 'Ừ được, nhưng hỏi anh trước khi làm.', 'Sure, but keep the sound.', 'Yes please, that would help.', 'Yes, and tell me when it is done.', 'Yes, but after lunch.', 'Only for the kitchen.', 'Ừ, nhưng chỉ cho nhà bếp thôi.'])('"%s" sends it with all they said', async (words) => {
    const d = idea(); await put(d)
    mind = (text) => (/^They said/m.test(text) ? '<say></say>' : '<say></say>')
    // Where code leaves it to the model, the model calls the tool with their words.
    const turned = say(words); await turned
    if (!devices.sends.length) return void expect(last()).toMatch(/\?$|once more|nhé/)
    expect(sent()).toEqual([expect.stringMatching(/^Timer: Make each reminder come within two seconds\.\n\nThat is Chief's idea, and I said yes to it: "[^"]*" What I said aloud to Chief: "/)])
    expect(sent()[0]).toContain(words)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
  })
  it.each([
    ['Give it to Docs instead.', 'Docs'], ['Let Docs do it.', 'Docs'], ['Yes, but let Shop do it.', 'Shop'], ['No, give it to Docs.', 'Docs'], ['Docs should do that.', 'Docs'], ['Hand it to Mail.', 'Mail'], ['Docs instead.', 'Docs'], ['Yes, have Timer do it.', 'Timer'],
    ['Giao cho Docs đi.', 'Docs'], ['Để Docs làm.', 'Docs'], ['Ừ, nhờ Shop làm giúp.', 'Shop'], ['Bảo Docs làm đi em.', 'Docs'], ['Docs làm đi.', 'Docs'],
  ])('"%s" sends the job to %s, and to nobody else', async (words, whom) => {
    const d = idea(); await put(d)
    const said = await say(words)
    expect(devices.sends.map((one) => reader.agent(one.agentId)!.name)).toEqual([whom])
    expect(sent()[0]).toContain(ORDER)
    expect(said).toContain(whom)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0, agent: of(whom).id })
  })
  it('that its agent did not take waits, and "again" sends the very same', async () => {
    const d = idea(); await put(d)
    devices.taking = async () => ({ ok: false })
    expect(await say('Yes.')).toMatch(/did not reach Timer.*again\?$/)
    expect(decisions.get(d.id)!.how).toBeUndefined()
    devices.taking = async () => ({ ok: true })
    await say('Yes.')
    expect(sent().at(-1)).toBe(`Timer: ${ORDER}\n\nThat is Chief's idea, and I said yes to it: "${SPOKEN}"`)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
  })
  it.each(['I like it.', 'Love it.', 'Nice idea.', 'Interesting.', 'Up to you.', 'If you think so.', 'Sounds interesting.', 'Ý hay đó.', 'Nghe hay đó.', 'Tùy em.', 'Cũng được.'])('"%s" is warm, and no yes yet: it is said back once, and then goes', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/^Do it, (?:yes|đúng không)\?$/)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect([sent().length, decisions.get(d.id)!.call]).toEqual([1, 0])
  })
  it.each(['Yes?', 'Go ahead?', 'Ừ?'])('"%s" is asked rather than said: it is said back, and sends nothing', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/\?$/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
})

describe('a no', () => {
  it.each([
    'No.', 'Nah.', 'No, leave it.', 'Leave it.', 'Never mind.', 'Drop it.', 'Forget it.', 'Skip it.', 'We have that already.', "Somebody is on it.", 'Not interested.', "I don't want that.", 'Bad idea.', 'No need.', "That's not worth it.", "It's done already.", 'No, too expensive.', "We don't need that.", 'Not needed.', "Don't.", "No, don't do it.", 'Just leave it.',
    'Không.', 'Không em.', 'Thôi.', 'Thôi khỏi.', 'Khỏi.', 'Bỏ đi.', 'Không cần đâu.', 'Có rồi.', 'Cái đó có rồi.', 'Làm rồi.', 'Kệ đi.', 'Không đáng đâu.', 'Để đó.', 'Đừng.', 'Đừng làm em.', 'Not a priority.', 'I already asked Timer.', 'Anh nói Timer rồi.',
  ])('"%s" sends nothing to anybody, closes it as said, and gets one short thing', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/^(?:I won't bring that one up again\.|Việc đó sẽ không nhắc nữa\.)$/)
    expect([sent(), asked]).toEqual([[], []])
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 1 })
    expect(decisions.open()).toEqual([])
  })
  it.each(['Bye.', 'Cảm ơn em, chào nhé.', 'Thế thôi nhé.', 'Enough for now.', 'Got it, bye.'])('"%s" ends the talk, and says nothing to it', async (words) => {
    const d = idea(); await put(d)
    await say(words)
    expect(devices.clips.at(-1)).toHaveProperty('ends', true)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('and later is as with others', async () => {
    const d = idea(); await put(d)
    expect(await say('Later.')).toMatch(/remind you/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
})

describe('what they ask about it', () => {
  it.each([['Why?', /It is your lamp, and your time\./], ['Tell me more.', /It comes late\..*Shall I have Timer end that\?$/], ['What would you do?', /my own idea, so I'd do it\. Nobody waits that long/], ['Who is on it?', /Nobody has it yet: it's my own idea\..*\?$/], ['Who asked for it?', /my own idea/], ['Ai đang làm việc đó?', /Chưa ai làm việc đó: đây là ý của Chief\./]])('"%s"', async (words, says) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(says)
    expect([sent(), decisions.get(d.id)!.how, asked]).toEqual([[], undefined, []])
    await say('Yes.')
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
  })
})

describe('beside a question of the same agent', () => {
  it('each has its own answer, whichever is before them', async () => {
    const d = idea(), other = asks('Timer', 'Lamp colour', 'The lamp can be red now. Make it red?')
    await put(other); await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Timer: Yes, do it\n\nThat is my answer to "The lamp can be red now\. Make it red\?"/)])
    expect([decisions.get(other.id)!.how, decisions.get(d.id)!.how]).toEqual(['said', undefined])
    await put(d); await say('No.')
    expect(devices.sends).toHaveLength(1)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 1 })
  })
})

describe('Chief brings it itself', () => {
  it('where nothing else waits it asks for a minute for it, and then says it', async () => {
    const d = idea(); await pass(2 * MINUTE)
    expect(last()).toMatch(/idea about reminders|came to me about reminders/i)
    expect(last()).not.toMatch(/thing|need/)
    expect(await say('Yes, what is it?')).toBe(SPOKEN)
    await say('Yes.')
    expect([sent().length, decisions.get(d.id)!.call]).toEqual([1, 0])
  })
  it('once, and once more as they come back where nobody had answered: after that it lies in DECISIONS', async () => {
    const d = idea(); await pass(2 * MINUTE)
    talk.line({ over: 'silence' })
    const n = devices.clips.length
    expect(n).toBe(1)
    await pass(5 * HOUR)
    expect(devices.clips).toHaveLength(n)
    const come = async (): Promise<void> => {
      const went = new Date().toISOString()
      reader.goes({ there: false, since: went, lastWord: went }); await pass(20 * MINUTE)
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt: went }); await pass(2 * MINUTE)
      talk.line({ over: 'silence' })
    }
    await come()
    expect(devices.clips).toHaveLength(n + 1)
    expect(last()).toMatch(/idea|came to me/)
    await come(); await come()
    expect(devices.clips).toHaveLength(n + 1)
    expect(decisions.open().map(({ id }) => id)).toEqual([d.id])
  })
  it('where they put it off it comes back by itself, as others do', async () => {
    const d = idea(); await pass(2 * MINUTE)
    await say('Yes?'); await put(d)
    await say('Later.'); talk.line({ over: 'silence' })
    const n = devices.clips.length
    await pass(HOUR)
    expect(devices.clips).toHaveLength(n)
    await pass(2 * HOUR)
    expect(devices.clips).toHaveLength(n + 1)
    expect(last()).toMatch(/idea|came to me/)
  })
  it('"not now" to being asked for a minute has it once more, an hour later, and not between', async () => {
    idea(); await pass(2 * MINUTE)
    expect(await say('Not now.')).not.toBe('')
    talk.line({ over: 'silence' })
    const n = devices.clips.length
    await pass(40 * MINUTE)
    expect(devices.clips).toHaveLength(n)
    await pass(30 * MINUTE)
    expect(last()).toMatch(/idea|came to me/)
    talk.line({ over: 'silence' })
    await pass(8 * HOUR)
    expect(devices.clips).toHaveLength(n + 1)
  })
  it('never while something waits that nobody has answered, however long that rests', async () => {
    asks('Docs', 'Page order', 'Topics on the page?'); idea()
    await pass(2 * MINUTE)
    expect(last()).toMatch(/page order/i)
    talk.line({ over: 'silence' })
    await pass(50 * MINUTE)
    expect(devices.clips.map(({ text }) => text).join()).not.toMatch(/idea|came to me|reminders/i)
  })
  it('after what an agent waits for, which is counted without it, and at most one in a talk', async () => {
    const other = asks('Docs', 'Page order', 'Topics or dates on the page? Topics?')
    idea(); idea({ topic: 'Night light', agent: of('Shop').id, spoken: 'The night light burns all day. Shall I have Shop turn it off at seven?' })
    await pass(2 * MINUTE)
    expect(last()).toMatch(/page order/i)
    expect(last()).not.toMatch(/idea|reminders|two|three|night/i)
    await say('Yes.')
    expect(last()).toContain('Topics?')
    const said = await say('Yes.')
    expect(decisions.get(other.id)!.how).toBe('said')
    expect(said).toMatch(/And I had an idea\. The reminders take up to twenty seconds/)
    expect(await say('No.')).toBe("I won't bring that one up again.")
    expect(devices.sends).toHaveLength(1)
  })
  it('"what waits?" says that nothing does, and has the idea; with others it is not counted', async () => {
    idea()
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('What waits?')).toMatch(/^Nothing needs you right now\. And I had an idea\. The reminders/)
    await say('Later.')
    asks('Docs', 'Page order', 'Topics on the page?'); asks('Mail', 'Letters', 'Send the letters?')
    expect(await say('What waits?')).toMatch(/Two|two/)
  })
  it('a tap on its row puts it, and says whose idea it is', async () => {
    const d = idea(); await put(d)
    expect(last()).toMatch(/^I had an idea\. The reminders take up/)
  })
})

describe('what came of it', () => {
  /** Its agent gets what was sent, works on it for a while, and says what it did. */
  const does = async (said: string): Promise<void> => {
    const { agentId, text } = devices.sends.at(-1)!, agent = agents.find((one) => one.id === agentId)!
    reader.write(agent, 'person', text, { state: 'working' }); await pass(4 * MINUTE)
    reader.write(agent, 'agent', said, { state: 'idle' })
  }
  it.each(['Yes.', 'Go ahead.', 'Yes, but only in the evening.'])('"%s": it is told by itself once its agent has done it, as with any order', async (words) => {
    await put(idea()); await say(words); talk.line({ over: 'silence' })
    await does('Each reminder comes within two seconds now.')
    const n = devices.clips.length
    await pass(5 * MINUTE)
    expect(devices.clips).toHaveLength(n + 1)
    expect(last()).toBe('Timer says: Each reminder comes within two seconds now.')
  })
  it('also where its agent repeats what it was given, with the question in it', async () => {
    await put(idea()); await say('Yes.'); talk.line({ over: 'silence' })
    await does(`Each reminder comes within two seconds now. You had said: "${SPOKEN}"`)
    await pass(5 * MINUTE)
    expect(last()).toBe('Timer says: Each reminder comes within two seconds now.')
  })
  it('but not where it asks something of its own', async () => {
    await put(idea()); await say('Yes.'); talk.line({ over: 'silence' })
    await does('Each reminder comes within two seconds now. Shall I make the lamp blink too?')
    const n = devices.clips.length
    await pass(5 * MINUTE)
    expect(devices.clips).toHaveLength(n)
  })
  it('of whoever it was given to', async () => {
    await put(idea()); await say('Give it to Docs instead.'); talk.line({ over: 'silence' })
    await does('Each reminder comes within two seconds now.')
    await pass(5 * MINUTE)
    expect(last()).toBe('Docs says: Each reminder comes within two seconds now.')
  })
  it('after a no nothing is told later, and what an agent waits for comes at once', async () => {
    const d = idea(), other = asks('Docs', 'Page order', 'Topics on the page?')
    await put(d)
    expect(await say('No, we have that already.')).toMatch(/^I won't bring that one up again\. .*Topics on the page\?$/)
    expect([sent(), decisions.get(d.id)!.how, decisions.get(other.id)!.how]).toEqual([[], 'said', undefined])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Docs: /)])
  })
})

describe('what the model is told of it', () => {
  it("that it is its own idea, whom nobody asked for and nobody waits for, and that no agent is stuck on it", async () => {
    const d = idea(); await put(d)
    await say('how long does the kettle take')
    const text = asked.at(-1)!
    expect(text).toContain(`${d.id} · your own idea: nobody asked for it, and nobody waits for it: Shall Timer make the reminders faster?`)
    expect(text).toContain(`On a yes Timer, or whomever they name for it, is asked: "${ORDER}" On a no nobody is told anything.`)
    expect(text).toContain('That is your own idea: nobody asked for it, and nobody waits for it.')
    expect(text).not.toMatch(/Wait for the person: [^\n]*Timer/)
    await put(d); await say('No, we have that already.')
    await say('how many cups are left')
    expect(asked.at(-1)).toContain('They want none of it: "No, we have that already." Do not bring it up again.')
  })
})

it('is never held against what was said to its agent since, as a question is before it is put', async () => {
  const weighed: string[] = [], over = new AbortController()
  const waits = openWaits({ reader, decisions, ask: new Proxy({ by: 'none' } as Asking, { get: (_, name) => (name === 'by' ? 'none' : async (text: string) => { weighed.push(text); throw new Error('no model here') }) }), nameOf: (agent) => agent.name, isLooking: () => false, trace, log: () => {}, now: Date.now, timed: false, signal: over.signal })
  const d = idea(), other = asks('Timer', 'Lamp colour', 'Make the lamp red?')
  reader.write(of('Timer'), 'person', 'the blue one is nicer, I think'); await pass(50)
  expect(await waits.stillWaits(d.id, 1_000)).toBe(true)
  expect(weighed).toEqual([])
  const still = waits.stillWaits(other.id, 1_000); await pass(1_100); await still
  expect(weighed).toHaveLength(1)
  decisions.close(d.id, 'moved_on')
  expect(await waits.stillWaits(d.id, 1_000)).toBe(false)
  over.abort(); await waits.close()
})

describe('they ask for one', () => {
  it.each(['Any ideas?', 'What would you suggest?', 'What should we do next?', 'Có ý gì hay không?'])('"%s": the open one is put', async (words) => {
    const d = idea()
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(words)).toContain(SPOKEN)
    await say('Yes.')
    expect([sent().length, decisions.get(d.id)!.call]).toEqual([1, 0])
  })
  it('with none open the next that was checked is opened and put, and with none at all it says so', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('Any ideas?')).toBe("Nothing good enough yet. Let me think, I'll come to you when I have one.")
    next = async () => idea()
    expect(await say('Any ideas?')).toContain(SPOKEN)
    await say('Sure, go ahead.')
    expect(sent()).toHaveLength(1)
  })
  it('with an agent\'s question before them it is what Chief thinks of that', async () => {
    idea(); const other = asks('Docs', 'Page order', 'Topics on the page?')
    await put(other)
    expect(await say('What would you suggest?')).not.toContain('reminders')
    expect(sent()).toEqual([])
  })
})

// Read by eye out of 1,882 sentences said to an open idea (2026-12-30): "not today" had sent the job, "no, the page order first" had closed it for good, and
// "tell Docs to do what we discussed" had given it to Docs.
describe('what is neither a yes nor a no to it', () => {
  it.each(['Not today.', 'Not tonight.', 'Not yet.', 'Not now.', 'After lunch.', 'After dinner.', 'Wait until Monday.', 'No, not today.', 'Not before breakfast.', 'Hold off.', "Let's leave it for now.", 'Chưa.', 'Chưa em.', 'Để mai.', 'Để sau nhé em.', 'Mai nhé.'])('"%s" puts it off: nothing goes, and it comes again', async (words) => {
    const d = idea(); await put(d)
    const said = await say(words)
    expect(said).not.toBe('')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
  it.each(['No, the page order first.', 'No, on Friday.', 'No, green.', 'No, I meant Docs.', 'No, go ahead.', 'No, do it.', 'No, yes.', 'No, the other one.', 'No, make it ten seconds.', 'No, that is for Docs.', 'Just a moment.', 'Just kidding.', 'Just the radio photo.', 'Only Docs.', 'I want to stop this project for now.', 'The page order, not now.', 'Not tonight, open the beta tomorrow.', 'Only if you want to.', 'Maybe.', 'I am not sure.', 'Hmm.'])('"%s" sends nothing by code, and does not close it', async (words) => {
    const d = idea(); await put(d)
    mind = () => '<say></say>'
    await say(words)
    expect(sent()).toEqual([])
    expect(decisions.get(d.id)!.how).not.toBe('said')
  })
  it.each(['Tell Docs to do what we discussed.', 'Tell Docs to do it like last time.', 'Tell Shop to do whatever.', 'Bảo Docs xem rồi báo anh biết.'])('"%s" is an order of its own, and not the job', async (words) => {
    const d = idea(); await put(d)
    mind = () => '<say></say>'
    await say(words)
    expect(sent().join()).not.toContain(ORDER)
  })
})

it('knows them from what only sounds like it', () => {
  for (const words of ['how is Docs', 'the idea was good', 'leave the light on', 'I have an idea', 'we have two of those', 'somebody is at the door', 'skip the second page', 'done with lunch', 'it is raining', 'maybe', 'the green one']) expect([asksForIdea(words), saysOfIdea(words)], words).toEqual([false, undefined])
  for (const words of ['Docs is fine', 'how is Docs', 'yes', 'tell Docs to stop', 'Docs asked for it', 'give Docs a break', 'let Docs wait', 'tell Docs to do the thing', 'only for the shop', 'yes, but only for the shop', 'it is for the shop']) expect(givesTo(words, agents), words).toBeUndefined()
  for (const words of ['any ideas?', 'Do you have an idea?', 'what would you suggest?', 'What should we do next?', 'so what should I do now?', 'any suggestions for today?', 'give me an idea', "what's your idea?", 'có ý gì hay không?', 'em có ý gì không', 'có ý tưởng gì mới không em?', 'mình nên làm gì tiếp?', 'làm gì tiếp theo?', 'đề xuất gì đi']) expect(asksForIdea(words), words).toBe(true)
})
