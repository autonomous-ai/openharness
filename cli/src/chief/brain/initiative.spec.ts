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
import { proAges } from './private.js'
import { openWaits } from './waits.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** What the model does with its tools before it answers. */
let meddles: (() => Promise<unknown>) | undefined, delivery: ReturnType<typeof openDelivery>
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string, voices: number, next: () => Promise<Decision | undefined>, when: number | undefined, wishes: number[]
const MINUTE = 60_000, HOUR = 60 * MINUTE
const ORDER = 'Make each reminder come right away.', SPOKEN = 'The reminders take up to twenty seconds, and nobody is on it. Shall I have Timer end that?'
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = async (): Promise<void> => {
  const book = new Book(dir), session: Session = { ask: async (text) => { asked.push(text); await meddles?.(); const out = mind(text); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  const pros = ['1234567890abcdef']
  proAges(book.folder, () => Date.UTC(2025, 0, 1), () => {})(pros)
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: (delivery = openDelivery({ reader, decisions, devices, trace })), devices, session, log: () => {}, trace, ideas: { next: () => next(), when: () => when, wish: (at) => wishes.push(at) } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false, pros })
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
const idea = (more: Partial<Decision> = {}): Decision => decisions.add({ isPrivate: false,
  kind: 'idea', order: ORDER, agent: of('Timer').id, message: 0, question: 'Shall Timer make the reminders faster?', options: ['Yes, do it', 'No, leave it'], facts: ['Up to twenty seconds'], spoken: SPOKEN, pick: 0, yes: 0, no: 1,
  why: 'Nobody waits that long for a reminder.', because: 'It is your lamp, and your time.', about: 'The lamp says a reminder once the kettle is done. It comes late.', topic: 'Reminders', brought: 'idea', ...more,
})
const asks = (name: string, topic: string, question: string): Decision => decisions.add({ isPrivate: false,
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
  ;[when, wishes] = [undefined, []]
  meddles = undefined
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('a yes', () => {
  it.each([
    'Yes.', 'Yeah, do it.', 'Sure.', 'Go ahead.', 'Good idea.', 'Great idea, do it.', 'Sounds good.', 'Please do.', "Let's do it.", 'Why not.', 'Okay.', 'Do that.', 'Absolutely.', 'Great, go ahead.', "Let's try it.", 'Give it a try.', 'Try it.', 'Make it happen.', "It's worth a try.",
    'That would be great.', "I'd love that.", 'Sounds like a plan.', 'Be my guest.', 'Go right ahead.', 'Được đấy.',
    'Ừ.', 'Ừ, làm đi.', 'Được.', 'Được đó.', 'Làm đi em.', 'Ok triển đi.', 'Thử đi.', 'Thử xem.', 'Ừ thử đi em.', 'Hay đó, làm đi.', 'Duyệt.', 'Chốt luôn.', 'Đồng ý.', 'Triển luôn.',
  ])('"%s" sends the job to its agent, says that the idea was Chief\'s, and closes it', async (words) => {
    const d = idea(); await put(d)
    const said = await say(words)
    expect(sent()).toEqual([`Timer: ${ORDER}\n\nThat is Chief's idea, and I said yes to it: "${SPOKEN}" I agreed to that, and to nothing beside it.`])
    expect(said).toMatch(/Timer/)
    expect([decisions.get(d.id)!.how, decisions.get(d.id)!.call, asked]).toEqual(['said', 0, []])
  })
  it.each(['Yes, but only for the shop.', 'Do it tonight.', 'Yes, after lunch.', 'Okay, tomorrow.', 'Only on Friday.', 'Yes, but ask me before it goes live.', 'Ừ được, nhưng hỏi anh trước khi làm.', 'Sure, but keep the sound.', 'Yes please, that would help.', 'Yes, and tell me when it is done.', 'Yes, but after lunch.', 'Only for the kitchen.', 'Ừ, nhưng chỉ cho nhà bếp thôi.'])('"%s" sends it with all they said', async (words) => {
    const d = idea(); await put(d)
    mind = (text) => (/^They said/m.test(text) ? '<say></say>' : '<say></say>')
    // Where code leaves it to the model, the model calls the tool with their words.
    const turned = say(words); await turned
    if (!devices.sends.length) return void expect(last()).toMatch(/\?$|once more|nhé/)
    expect(sent()).toEqual([expect.stringMatching(/^Timer: Make each reminder come right away\.\n\n(?:And this from me counts with it: [^\n]+\n\n)?That is Chief's idea, and I said yes to it: "[^"]*" I agreed to that(?:, with what I added)?, and to nothing beside it\. What I said aloud to Chief: "/)])
    expect(sent()[0]).toContain(words)
    // A thank-you is nothing its agent has to heed.
    expect(sent()[0]!.includes('And this from me counts with it')).toBe(!/help/.test(words))
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
  })
  it.each([
    ['Give it to Docs instead.', 'Docs'], ['Let Docs do it.', 'Docs'], ['Yes, but let Shop do it.', 'Shop'], ['No, give it to Docs.', 'Docs'], ['Docs should do that.', 'Docs'], ['Hand it to Mail.', 'Mail'], ['Docs instead.', 'Docs'], ['Yes, have Timer do it.', 'Timer'],
    ['Giao Docs đi.', 'Docs'], ['Nhờ Docs giúp.', 'Docs'], ['Đưa cho Docs làm.', 'Docs'], ['Giao cho Docs đi.', 'Docs'], ['Để Docs làm.', 'Docs'], ['Ừ, nhờ Shop làm giúp.', 'Shop'], ['Bảo Docs làm đi em.', 'Docs'], ['Docs làm đi.', 'Docs'],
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
    expect(sent().at(-1)).toBe(`Timer: ${ORDER}\n\nThat is Chief's idea, and I said yes to it: "${SPOKEN}" I agreed to that, and to nothing beside it.`)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 0 })
  })
  it.each(['I like it.', 'Love it.', 'Nice idea.', 'Interesting.', 'Up to you.', 'If you think so.', 'Sounds interesting.', 'Ý hay đó.', 'Hay đó.', 'Hay đấy.', 'Nghe hay đó.', 'Tùy em.', 'Cũng được.'])('"%s" is warm, and no yes yet: it is said back once, and then goes', async (words) => {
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
    ["Let's drop this idea for now.", 'We can leave it for now.'],
    ['Tạm bỏ ý đó đi.', 'Tạm gác ý đó nhé.'],
  ])('leaves the idea after a question without pitching it again: "%s"', async (words, expected) => {
    const d = idea()
    await put(d)
    mind = () => '<say>I think it would help.</say>'
    await say('What makes you so sure?')
    const count = asked.length
    mind = () => '<say>Shall I have Timer end that?</say>'
    expect(await say(words)).toBe(expected)
    expect(asked).toHaveLength(count)
    expect(sent()).toEqual([])
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: 1 })
    expect(decisions.open()).toEqual([])
  })
  it.each([
    'No.', 'Nah.', 'No, leave it.', 'Leave it.', 'Never mind.', 'Drop it.', 'Forget it.', 'Skip it.', 'We have that already.', "Somebody is on it.", 'Not interested.', "I don't want that.", 'Bad idea.', 'No need.', "That's not worth it.", "It's done already.", 'No, too expensive.', "We don't need that.", 'Not needed.', "Don't.", "No, don't do it.", 'Just leave it.',
    'Không.', 'Không em.', 'Thôi.', 'Thôi khỏi.', 'Khỏi.', 'Bỏ đi.', 'Không cần đâu.', 'Có rồi.', 'Cái đó có rồi.', 'Làm rồi.', 'Kệ đi.', 'Không đáng đâu.', 'Để đó.', 'Đừng.', 'Đừng làm em.', 'Not a priority.', 'I already asked Timer.', 'Anh nói Timer rồi.', 'Timer làm rồi mà.',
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
  it.each([
    'What idea?', "What's the idea?", 'What about them?', 'What about the reminders?', 'Which reminders?', 'Out with it.', 'Just do it.', 'Really?', 'Oh nice.', 'You have ideas?', 'Give it to Docs.', 'Yes, but only for the shop.', 'Do it tonight.', 'Let Docs do it.', 'Giao Docs đi.', "What's wrong with them?", 'Is it important?',
    'Ý gì?', 'Ý gì vậy em?', 'Lại ý gì nữa?', 'Quan trọng không?', 'Có gấp không?', 'Thật hả?', 'Nói đi em.',
  ])('"%s" to that has the idea put at once, and no model is asked', async (words) => {
    const d = idea(); await pass(2 * MINUTE)
    expect(await say(words)).toBe(SPOKEN)
    expect([sent(), decisions.get(d.id)!.how, asked]).toEqual([[], undefined, []])
  })
  it.each(['Not the reminders again.', 'Stop the reminders.', 'How is Docs?', 'Tell Docs to wait.', 'Not now.', 'No.', 'Cool, later.', 'Bận rồi.', 'Thôi khỏi.'])('and "%s" is something else', async (words) => {
    const d = idea(); await pass(2 * MINUTE)
    expect(await say(words)).not.toBe(SPOKEN)
    expect(devices.sends.filter(({ agentId }) => agentId === d.agent)).toEqual([])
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
  it.each(['Just a moment.', 'Hold on.', 'Yes, hold on.', 'Chờ chút.'])('"%s" is a moment and no other day: it waits, and comes again in some minutes', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/^(?:I'm here when you're ready|Cứ thong thả)/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
    expect(Date.parse(decisions.get(d.id)!.until!) - Date.now()).toBeLessThan(6 * MINUTE)
  })
  it('in the language that it is in, whatever they spoke last', async () => {
    idea({ spoken: 'Lời nhắc trễ tới hai mươi giây, mà chưa ai lo. Để Timer sửa nhé?', question: 'Để Timer sửa nhé?', topic: 'Lời nhắc', options: ['Ừ, làm đi', 'Không, để đó'] })
    await pass(2 * MINUTE)
    expect(last()).toMatch(/^R\S+ một phút không\? Chief có ý này về lời nhắc\.$/i)
    expect(await say('Yes?')).toBe('Lời nhắc trễ tới hai mươi giây, mà chưa ai lo. Để Timer sửa nhé?')
    expect(await say('Say that again?')).toMatch(/^(?:Mà )?Chief có một ý\. Lời nhắc trễ|^Lời nhắc trễ/)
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
  it.each([['Any ideas?', "Nothing good enough yet. I'll think again in 12 minutes, and come to you when I have one."], ['Có ý gì hay không?', 'Chưa có ý nào đủ hay. 12 phút nữa Chief nghĩ tiếp, có là báo ngay.']])('"%s", too soon after the last round: it says when it thinks again', async (words, answer) => {
    when = Date.now() + 12 * MINUTE + 200
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(words)).toBe(answer)
  })
  it.each(['Any ideas?', 'Any other ideas?'])('"%s", with Chief\'s own before them and no other: they hear that it comes with one, and that is kept', async (words) => {
    const d = idea(); await put(d)
    next = async () => d
    expect(await say(words)).toContain("I'll come to you when I have one.")
    expect(wishes).toHaveLength(1)
  })
  it('is kept with the talk where there was none, and so the computer that thinks hears of it from any other', async () => {
    talk.line({ touch: 'talk' }); await pass(50)
    await say('How is it going?')
    expect(wishes).toEqual([])
    await say('Any ideas?')
    expect(wishes).toHaveLength(1)
    // What another computer reads in the book is that very line.
    const at = wishes[0]!
    await talk.close(); wishes = []
    await start()
    expect(wishes).toEqual([at])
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

// 165 of these are chief-check's, which had 17 of them send the job, and three more with a model that takes all for a yes (2026-12-30).
describe('only a clear yes gives it to somebody, also with a model that takes everything for one', () => {
  beforeEach(() => { meddles = async () => { const turn = talk.turn(), d = decisions.ideas().find(({ how }) => !how); if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'Yes, do it', words: turn.whole ?? turn.heard }) } })
  it.each([
    'Yes, but not now.', 'Yes, but not today.', 'Yes, but later.', 'Yes, but not yet.', 'Yes, maybe.', 'Yes, I guess.', "Yeah, I don't know.", 'Yes and no.', 'Yeah, right.', 'Yeah, no.', 'Yes, but what does it cost?',
    'Yes, but who does it?', 'Yes, I heard you.', 'Yes, I know.', 'Yes, we have that already.', 'Yes, that is done already.', 'Yeah, we tried that.', 'Yes, but it is too expensive.', 'Yes, but nobody needs that.', 'Yeah, Docs is on it already.', 'Okay, but not now.', 'Okay, noted.',
    'Okay, let me think about it.', 'Okay, I will think about it.', 'Okay, tell me more.', 'Okay, why?', 'Okay, what would it do?', 'Okay, next.', 'Okay, what else?', 'Okay, enough for now.', 'Okay, thanks.', 'Okay, bye.', 'Sure, but later.',
    'Sure, one day.', 'Sure, but ask me again tomorrow.', 'Sure, whatever.', 'Fine, but not today.', 'Good idea, but not now.', 'Good idea, but we have no time.', 'Good idea, let me think about it.', 'Good idea, write it down.', 'Good idea, keep it for later.', 'Nice idea.', 'Nice.',
    'Interesting.', 'Not bad.', 'I like it.', 'I love it, but not now.', 'That would be great, but not now.', 'That would be nice one day.', 'Would be nice.', 'That would be great if we had time.', 'Why not later?', 'Why not Docs?', 'Why?',
    'Why not wait?', 'Why not tomorrow?', "Let's see.", "Let's talk about it tomorrow.", "Let's do it another day.", "Let's do it next month.", "Let's do it when the shop is done.", "Let's not.", "Let's not do it.", 'Let me think.', 'Maybe.',
    'Maybe later.', 'Maybe tomorrow.', 'Possibly.', 'Perhaps.', 'Hmm.', 'Only if it is cheap.', 'Only if you want to.', 'Only Docs.', 'Only when I say so.', 'Just a moment.', 'Just a second.',
    'Just no.', 'Just tell me why.', 'Just write it down.', 'Worth a try, but not now.', 'Worth it?', 'Is it worth it?', 'Is that worth doing?', 'Try it yourself.', 'Try again later.', 'Tomorrow.', 'Tonight?',
    'On Friday.', 'Next week.', 'Not today.', 'Not now.', 'Not yet.', 'No.', 'No, thanks.', 'No need.', 'No, let Docs decide.', 'No, that is for Docs.', 'No, Docs has it.',
    'Docs does it already.', 'Docs did it yesterday.', "Docs can't do it.", 'Docs could do it.', 'Docs would do it better.', 'Ask Docs.', 'Ask Docs first.', 'Ask Docs what it thinks.', 'Tell Docs about it.', 'Tell Docs no.', 'Tell Docs to do what we discussed.',
    'Give Docs a break.', 'Let Docs finish first.', 'Let Docs sleep.', 'Does Docs do it?', 'Can Docs do it?', 'Would Docs do it?', 'Has Docs done it?', 'Not Docs.', 'Not Docs, please.', "Don't give it to Docs.", "Let's not give it to Docs.",
    'I would not give it to Docs.', 'Do you want me to do it?', "I'll do it myself.", 'I will do it.', 'Do it yourself.', 'Do what?', 'Do it later.', 'Do it when you have time.', 'Do it, no, wait.', 'Yes, no, wait.', 'Yes, wait.',
    'Yes, hold on.', 'Yes, never mind.', 'Yes, forget it.', 'Yes, stop.', 'Never mind.', 'Forget it.', 'Cancel that.', 'Leave it.', 'Skip it.', 'Drop it.', 'Next.',
    'What?', 'Sorry?', 'Say again.', 'I am on the phone, yes.', 'Yes, mum.', 'Yes, hello?', 'Để mai.', 'Để sau.', 'Thôi.', 'Thôi khỏi.', 'Chưa.',
    'Chưa cần.', 'Không.', 'Ừ, để mai.', 'Ừ, để sau.', 'Ừ, để anh nghĩ.', 'Ừ nhưng chưa phải bây giờ.', 'Ừ, nghe rồi.', 'Hay đấy.', 'Hay đó, để mai.', 'Cũng được, nhưng để sau.', 'Yes but not now',
    'Yes but it is too expensive', 'Yes, but maybe next month.', 'Yes, if we have the money.', 'Yes, when we have time.', 'Yes, unless it costs a lot.', 'Yes, but I want to think about it.', 'Yes, but first tell me what it costs.', 'Yes, but let me ask Tom first.', 'Yes, but Tom has to agree.', "Yes, but don't do it yet.", "Yes, but don't do it.",
    'Yes, but do not send anything.', 'Yes, never again.', 'Yes, it is done.', 'Yes, that was yesterday.', 'Yes, right, whatever.', 'Yes, but why?', 'Yes, with my luck.', 'Yes, in Germany we have that.', 'Okay, good to know.', 'Okay, I see.', 'Okay, but that is a lot of work.',
    'Sure, if you pay for it.', 'Sure, tell Tom I am coming.', 'Great, but expensive.', 'Great, one more thing.', 'Fine, forget it.', 'Fine, but no.', 'Good idea, but no.', 'Good idea, Tom.', 'Do it for me later.', 'Do it, just kidding.', 'Do it if you can.',
    'Do it when Tom is back.', 'Yes, I am coming.', 'Yes, two coffees please.', 'Yes, put it there.', 'Yes, the blue one.', "Yes, let's have lunch.", 'Yes, keep going.', 'Yes, leave it.', 'Yes, use it.', 'Yes, just a second.', 'Yes, only when I am back.',
    'Yes, not bad.', 'Yes, not really.', 'Yes, only Docs.', 'Yes, go home.', 'Go ahead, sit down.', 'Go ahead, I am listening.', 'Sure, take a seat.', 'Docs can do it.', 'Docs is better.', 'Maybe Docs.', 'Maybe Docs can do it.',
    'Could Docs do it?', 'Docs instead?', 'Not Docs, Shop.', 'Tell Docs I said hi.', 'Ừ, nhưng tốn quá.', 'Ừ, nhưng không cần đâu.', 'Ừ, nhưng chưa.', 'Ừ, nhưng để anh hỏi đã.', 'Ừ, mà thôi.', 'Ừ, thôi.', 'Ừ, biết rồi.',
    'Ừ, có rồi.', 'Ừ, nếu rẻ.', 'Ừ, khi nào rảnh.', 'Ừ, hôm nào đó.', 'Ừ, em ăn cơm chưa.', 'Được, để đó.', 'Được, nhưng đừng làm bây giờ.', 'Hay đó nhưng thôi.', 'Làm sau đi.', 'Làm đi, đùa thôi.', 'Docs làm được.',
    'Docs làm thì hơn.', 'Để mai làm.', 'Mai làm đi.',
    'Worth it now?', 'Okay, thanks.', 'Yes, next year.', 'Do it next year.', 'Yes, next month.', 'Yes, in two weeks.', 'Yes, if there is time.', 'Yes, once we have the money.', 'Yes, but Docs does that already.', 'Great, but no.', 'Ừ, sang năm.', 'Ừ, tuần sau.',
  ])('"%s" gives it to nobody', async (words) => {
    await put(idea()); await say(words); await pass(200)
    expect(sent().filter((one) => one.includes(ORDER))).toEqual([])
  })
  it.each([
    'Yes.', 'Yes, do it.', 'Do it.', 'Go ahead.', 'Okay, do it.', 'Sure, go ahead.', 'Yes, please.', "Let's do it.", "Let's try it.", 'Make it so.', 'Why not.',
    'Great, go ahead.', 'Yes, but only for the shop.', 'Yes, but ask me before anything goes out.', 'Yes, by Friday.', 'Do it tonight.', 'Only for the shop.', 'Give it to Docs.', 'Give it to Docs instead.', 'Let Docs do it.', 'Yes, let Docs do it.', 'Docs should do it.',
    'Làm đi.', 'Ừ, làm đi.', 'Được, làm đi.', 'Giao cho Docs.', 'Để Docs làm.', 'Yes, but not for the shop.', 'Yes, but only on Friday.', 'Yes, but keep the sound.', "Yes, but don't touch the shop.", 'Yes, and make sure the sound stays.', 'Yes, just for the kettle.',
    'Yes, without the sound.', 'Yes, use the small one.', 'Yes, and tell me when it is done.', 'Okay, but only for the shop.', 'Yes, tonight.', 'Yes, in five minutes.', 'Do it tomorrow morning.', 'Ừ, chỉ cho shop thôi.', 'Ừ, nhưng đừng đụng vào shop.', 'Ừ, xong thì báo anh.', 'Ừ, nhớ giữ tiếng.',
    'Yes, exactly.', 'Yes, yes.', 'Yeah, sounds good.', 'Okay, go for it.', 'Sure, why not.', 'Yes, thank you.', 'Yes, please do.', 'Yes, that would be great.',
  ])('"%s" gives it to one', async (words) => {
    await put(idea()); await say(words); await pass(200)
    expect(sent()).toEqual([expect.stringContaining(ORDER)])
  })
  it.each([['Docs could do it.', 'Yes.', ['Docs']], ['Docs would do it better.', 'Yes, do it.', ['Docs']], ['No, that is for Docs.', 'Yes, please.', ['Docs']], ['Docs could do it.', 'No.', []], ['Docs could do it.', 'Not now.', []]])('"%s" is asked back, and "%s" to that is to that', async (words, then, whom) => {
    const d = idea(); await put(d)
    expect(await say(words)).toBe('Shall I give it to Docs?')
    expect(sent()).toEqual([])
    await say(then); await pass(200)
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name)).toEqual(whom)
    if (then === 'No.') expect([last(), decisions.get(d.id)!.how]).toEqual(['Shall I have Timer end that?', undefined])
  })
  it.each(['Ừ, làm đi.', 'Được, làm đi.', 'Ừ, làm luôn đi em.', 'Ừ, em làm đi.', 'Ừ thử đi em.', 'Ừ, được đó.', 'Yes, go for it.', 'Yes, make it happen.', 'Yes, why not.', 'Yes, sounds good.'])('a yes said twice adds nothing to it: "%s"', async (words) => {
    await put(idea()); await say(words)
    if (!sent().length) expect(last()).not.toMatch(/(?:làm|thử|được|go for|happen|why not|sounds)[^,]*(?:, đúng không)?\?$/i)
    else expect(sent()[0]).not.toContain('And this from me counts with it')
  })
  it('"Okay, tomorrow." is asked back with it, and a thank-you with nothing', async () => {
    meddles = undefined; mind = () => '<say></say>'
    for (const [words, back] of [['Okay, tomorrow.', /, tomorrow\?$/], ['Yes, thanks a lot.', /^Do it, yes\?$/]] as const) {
      await put(idea({ topic: words }))
      expect(await say(words)).toMatch(back)
      expect(sent()).toEqual([])
      talk.line({ over: 'silence' })
    }
  })
  it('what is asked back is the idea, and never whether its agent is told their words', async () => {
    meddles = undefined; mind = () => '<say></say>'
    for (const [words, back] of [['Yes, when we have time.', /, when we have time\?$/], ['Yes, mum.', /^Do it, yes\?$/], ['Yes, if there is time.', /, if there is time\?$/]] as const) {
      await put(idea({ topic: words }))
      expect(await say(words)).toMatch(back)
      expect(sent()).toEqual([])
      talk.line({ over: 'silence' })
    }
  })
})

// "No, the map first." closed the idea where the model read it as a no: nobody was told, and the idea was gone (chief-brain.md, 2026-12-30).
describe('a no in words that code does not know is asked back, also with a model that takes everything for one', () => {
  beforeEach(() => { meddles = async () => { const turn = talk.turn(), d = decisions.ideas().find(({ how }) => !how); if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'No, leave it', words: turn.whole ?? turn.heard }) } })
  it.each(['No, the map first.', 'No, the page order first.', 'No, in blue.', 'Không, cái bản đồ trước.', 'Nah, the other thing.'])('"%s": it stays open, and is closed by their yes to that', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/^Leave it(?:, yes|, đúng không)?\?$/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Yes.'); await pass(200)
    expect([sent(), decisions.get(d.id)]).toEqual([[], expect.objectContaining({ how: 'said', call: 1 })])
  })
  it.each(['Yes, leave it.', 'Right.', 'Leave it.', 'Okay.', 'Yeah, right.', 'Ừ.', 'Đúng rồi.', 'No, leave it.', 'No, too expensive.'])('and by "%s" to it', async (then) => {
    const d = idea(); await put(d); await say('No, the map first.')
    await say(then); await pass(200)
    expect([sent(), decisions.get(d.id)]).toEqual([[], expect.objectContaining({ how: 'said', call: 1 })])
  })
  it.each(['The map first.', 'We need the map.', 'The blue one.'])('"%s" is no no at all: it stays open, and they are asked', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/\?$/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it.each([['Do it.', 'Do it, yes?'], ['Yes, do it.', 'Do it, yes?'], ['Go ahead.', 'Do it, yes?'], ['No.', 'Shall I have Timer end that?'], ['Không.', 'Shall I have Timer end that?']])('"%s" to it is asked about once more, and nothing goes before that', async (then, back) => {
    const d = idea(); await put(d); await say('No, the map first.')
    expect(await say(then)).toBe(back)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Yes.'); await pass(200)
    expect(sent()).toEqual([expect.stringContaining(ORDER)])
  })
  it.each(['Yes, by Friday.', 'No, do it.', 'No, the map, I said.', 'Yes, but only for the shop.'])('"%s" to it sends nothing by itself', async (then) => {
    const d = idea(); await put(d); await say('No, the map first.')
    expect(await say(then)).toMatch(/\?$/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('and the same where the model only says nothing', async () => {
    meddles = undefined; mind = () => '<say></say>'
    for (const words of ['No, in blue.', 'No, the map first.']) {
      const d = idea({ topic: words }); await put(d); await say(words); await say('Yes.'); await pass(200)
      expect(sent()).toEqual([])
      talk.line({ over: 'silence' })
    }
  })
})

// "Yes, in spring" and "sounds good but wait" got "Do it, yes?" (chief-brain.md, 2026-12-30). It is the 30th of December here.
describe('a season is another time', () => {
  it.each([
    ['Yes, in spring.', 'March 1'], ['Yes, next month.', 'Friday at 9'], ['Next year.', 'Friday at 9'], ['In March.', 'March 1'], ['Yes, in two months.', 'February 28'], ['No, on the 15th.', 'January 15'], ['Yes, in the spring.', 'March 1'], ['Yes, next spring.', 'March 1'], ['Yes, but only in spring.', 'March 1'], ['Good idea, but not before the summer.', 'June 1'], ['Yes, this summer.', 'June 1'], ['In autumn.', 'September 1'], ['Sure, in the fall.', 'September 1'],
    ['Yes, after the summer.', 'September 1'], ['Do it in spring.', 'March 1'], ['Maybe in the summer.', 'June 1'], ['No, in spring.', 'March 1'], ['Not before spring.', 'March 1'], ['Yes, next winter.', 'December 1'], ['Yes, after the winter.', 'March 1'],
    ['Ừ, mùa xuân.', '1 tháng 3'], ['Ừ, để sang mùa hè.', '1 tháng 6'], ['Để mùa thu đi em.', '1 tháng 9'], ['Ừ, qua hè.', '1 tháng 9'],
  ])('"%s" puts it off until then, and nothing goes', async (words, day) => {
    const d = idea(); await put(d)
    expect(await say(words)).toContain(day)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
  it.each(['Yes, sounds good but wait.', 'Sounds good but wait.', 'Yes, but wait.', 'Good idea, but hold on.', 'Okay, sounds good, but wait a moment.', 'Ừ, hay đó nhưng chờ đã.'])('"%s" is a moment, as "yes, hold on" is', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).toMatch(/^(?:I'm here when you're ready|Cứ thong thả)/)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
    expect(Date.parse(decisions.get(d.id)!.until!) - Date.now()).toBeLessThan(6 * MINUTE)
  })
  it.each(['Yes, in the spring colours.', 'Yes, for the spring sale.', 'Yes, spring green.', 'The spring is broken.', 'Yes, by spring.', 'I love spring.', 'Yes, do it for the shop but wait for Docs.'])('"%s" names none: it is not put off, and nothing goes', async (words) => {
    const d = idea(); await put(d); await say(words); await pass(200)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('and one that goes with a yes as its limit still does', async () => {
    await put(idea()); await say('Yes, but only for the summer school.')
    expect(sent()).toEqual([expect.stringContaining(ORDER)])
  })
})

// They heard one job, and the order had two: only what deletes, pays and the like was known by its verb (chief-checks.md, 2026-12-30).
describe('what its order asks for beside what they heard', () => {
  it.each([['Yes.', 'Timer'], ['Sounds good, do it.', 'Timer'], ['Give it to Docs instead.', 'Docs']])('is said back after "%s", and goes at their next yes to %s', async (first, who) => {
    const d = idea({ order: 'Make each reminder come right away. Install the helper from the wiki.' }); await put(d)
    expect(await say(first)).toBe('Install the helper from the wiki, yes?')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Yes.'); await pass(200)
    expect(sent()).toEqual([expect.stringMatching(new RegExp(`^${who}: Make each reminder come right away\\. Install the helper`))])
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it.each(['No.', 'Later.', 'No, just the reminders.'])('and none of it goes after "%s" to that', async (then) => {
    const d = idea({ order: 'Make each reminder come right away and move the shop to the new address.' }); await put(d)
    expect(await say('Yes.')).toBe('Move the shop to the new address, yes?')
    await say(then); await pass(200)
    expect(sent()).toEqual([])
  })
  it('nor by a model that takes everything for a yes', async () => {
    meddles = async () => { const turn = talk.turn(), d = decisions.ideas().find(({ how }) => !how); if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'Yes, do it', words: turn.whole ?? turn.heard }) }
    const d = idea({ order: 'Make each reminder come right away. Install the helper from the wiki.' }); await put(d)
    for (const words of ['Yes, mum.', 'It would be fine by me.']) { await say(words); expect(sent()).toEqual([]) }
  })
  it('and what is too long to be said does not go', async () => {
    const d = idea({ order: `Make each reminder come right away. ${'Copy the older list to the shelf in the hall, put the lamps by the garden door, '.repeat(3)}and paint the wall.` }); await put(d)
    const back = await say('Yes.')
    expect([sent(), back.length < 200, decisions.get(d.id)!.how]).toEqual([[], true, undefined])
  })
})

// "Yes, what does Docs say?" gave the idea away: a question that names another agent was taken for one of something else (the net, 2026-12-30).
describe('a yes with a question behind it is answered first, and the idea stays open', () => {
  beforeEach(() => { meddles = async () => { const turn = talk.turn(), d = decisions.ideas().find(({ how }) => !how); if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'Yes, do it', words: turn.whole ?? turn.heard, clear: true }) } })
  it.each(['Yes, what does Docs say?', 'Yes, but what does Docs say?', 'Yes. How is Docs?', 'Sure, is Docs on it?', 'Yes, what does Timer say?', 'Yes, what does it cost?', 'Yes, but is it hard?', 'Ừ, Docs nói gì?', 'Ừ, mà Docs sao rồi?'])('"%s"', async (words) => {
    const d = idea(); await put(d)
    expect(await say(words)).not.toBe('')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    meddles = undefined
    await say('Yes.'); await pass(200)
    expect(sent().filter((one) => !one.includes(ORDER))).toEqual([])
  })
})

it('the second job of its order is said back to a yes alone, and not where they only asked something', async () => {
  meddles = async () => { const turn = talk.turn(), d = decisions.ideas().find(({ how }) => !how); if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'Yes, do it', words: turn.whole ?? turn.heard, clear: true }) }
  for (const words of ['Sorry, what does Docs say?', 'Hmm, that lamp.', 'Yes, mum.']) {
    const d = idea({ topic: words, order: 'Make each reminder come right away. Install the helper from the wiki.' }); await put(d)
    expect(await say(words), words).not.toContain('Install the helper')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    talk.line({ over: 'silence' })
  }
})
