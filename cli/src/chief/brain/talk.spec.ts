import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, ChiefClip, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { literal } from './literal.js'
import { openNotes, type Notes } from './notes.js'
import { codeLine } from './offerMark.js'
import { redact } from '../listen/redact.js'
import { sectionsOf, stamp, withPassing, writeSection } from './page.js'
import { untilFree } from './reason.js'
import { prompt } from './prompts.js'
import { openSession, SessionFailed, type AskOptions, type Session } from './session.js'
import type { Behind } from './speech.js'
import { MOMENTS } from '../standby.js'
import { openTalk, TALK_HOLDS, type Talk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder, obeys, readsSent, takenIn, written } from './testing/fakes.js'

/** The last line of a request, whatever the code: behind [before], and nothing after it. */
const endsWithCode = (before: RegExp): RegExp => new RegExp(`${before.source}\\n${literal(codeLine('~')).replace('~', '\\w+')}$`)

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk
let site: ChiefAgent, docs: ChiefAgent, dir: string
/** What the model was given, turn by turn, and what it makes of it. */
let asked: string[]
/** How often a talk was over for the session: it may begin anew then. */
let betweens = 0
let mind: (text: string, options: AskOptions) => Promise<string> | string
let voices = 0

const RAW = 'just as it is: '
/** That it looks something up, as they hear it. */
const LOOKS = MOMENTS.en.asked.map((one) => one.replace(/^\[\w+\] /, ''))
/** That an agent took it, in one of the ways there are to say so. */
const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/, WENT_VI = /^(?:Gửi cho [^!]+ rồi nhé!|Đã (?:nhắn|hỏi) [^:]+: [^.]+\.|[^.!?]+ nhận được rồi\.|[^.!?]+ có rồi nhé\.|[^.!?]+, gửi cho [^.]+ rồi\.)$/
const wentTo = (who: string): RegExp => new RegExp(`^(?:Sent to ${who}!|(?:Told|Asked) ${who}: [^.]+\\.|Done, it is with ${who}\\.|It is with ${who} now\\.|[^.?!]+, sent to ${who}\\.|Gửi cho ${who} rồi nhé!|Đã (?:nhắn|hỏi) ${who}: [^.]+\\.|${who} nhận được rồi\\.|${who} có rồi nhé\\.)$`)
const session: Session = {
  between: () => { betweens++ },
  ask: async (...given) => await obeys(() => talk, delivery, () => reader.agents(), async (text, options = {}) => {
    asked.push(text)
    const { signal } = options
    const cut = new Promise<never>((_, reject) => { signal?.addEventListener('abort', () => queueMicrotask(() => reject(new SessionFailed('cancelled', true))), { once: true }) })
    cut.catch(() => { /* heard below, unless the mind failed first */ })
    const wrote = await Promise.race([Promise.resolve(mind(text, options)), cut])
    // What a mind here answers is what it means to be heard, unless it says that this is all it wrote.
    const out = wrote.startsWith(RAW) ? coded(wrote.slice(RAW.length), text) : wrote === '-' ? '<say></say>' : written(wrote, text)
    // It comes a few letters at a time, as the real one's does.
    for (let at = 9; at < out.length + 9; at += 9) options.onText?.(out.slice(0, at), false)
    return { text: out, tokens: 1, run: { out, tools: [], ms: 1, tokens: 1 } }
  })(...given),
  close: async () => {},
}
/** What whoever watches is shown, each step as it stands at the end. */
let steps: Map<string, Step>
/** What sounds as if something went, beside what always does. */
let sounds: (one: string) => boolean
const trace: Trace = (step) => {
  const id = step.id ?? `s${steps.size + 1}`
  steps.set(id, { ...steps.get(id), ...step, id } as Step)
  return id
}
const story = (): string[] => [...steps.values()].map((step) => `${step.id} ${step.kind}${step.from?.length ? ` from ${step.from.join(' ')}` : ''}: ${step.title.replace(/\[[a-z]+\] /g, '')}`)
const start = (model = session): Talk => talk = openTalk({
  book: new Book(dir), reader, decisions, notes, delivery, devices, session: model, now: () => Date.now(), log: (line) => { if (process.env.LOUD) console.log(line) }, trace, claims: readsSent((one) => sounds(one)),
})
const hear = (text: string): string => {
  const id = `v${++voices}`
  talk.line({ heard: { id, text } })
  return id
}
/** Until the turn is over, whatever is said. */
const answered = async (): Promise<void> => { while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
const say = async (text: string): Promise<ChiefClip> => {
  hear(text)
  return devices.says()
}
/** They tap a row of the list, and are told that one. */
const tap = async (row = 0): Promise<ChiefClip> => {
  talk.line({ touch: 'next', decision: decisions.open()[row]?.id ?? 'none' })
  return devices.says()
}
const open = (agent: ChiefAgent, question: string, more: Partial<Decision> = {}): Decision => decisions.add({
  kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options: ['Yes', 'Keep it closed'], facts: ['31 of 31 checks pass'],
  spoken: `The work is ready. ${question}`, pick: 1, why: 'Euros are untested.', ...more,
})
const decide = (decision: string, words: string, option?: string) => delivery.decide(talk.turn(), { decision, option, words })

beforeEach(async () => {
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', now: () => Date.now(), log: () => {} })
  notes = await openNotes({ book: new Book(dir), log: () => {} })
  steps = new Map()
  delivery = openDelivery({ reader, decisions, devices, trace })
  asked = []
  sounds = () => false
  mind = () => { throw new Error('no model was needed') }
  start()
})
afterEach(async () => {
  vi.useRealTimers()
  await talk.close()
  decisions.stop()
  // Whatever Chief writes into a request of its own, a code, a number, a name, the model reads as it stands: the door masks secrets in all of it.
  expect(asked.filter((one) => redact(one) !== one)).toEqual([])
})

describe('a fact told to Chief alone', () => {
  const fact = 'The demo has moved to Friday.'
  const old = 'I am planning the demo for Wednesday.'
  const ask = async (heard = fact) => {
    hear(heard)
    await answered()
    return devices.clips.at(-1)?.text
  }
  beforeEach(() => {
    mind = () => 'Understood.'
  })

  it('offers the person’s own clause once and sends to that agent only after a fresh yes', async () => {
    reader.write(site, 'agent', old)
    expect(await ask()).toBe('Site is planning the demo for Wednesday. Tell Site the demo has moved to Friday?')
    expect(devices.sends).toEqual([])
    expect(notes.rules()).toEqual([])
    await ask('Yes')
    expect(devices.sends).toEqual([{ agentId: site.id, text: fact }])
    await ask('Yes')
    expect(devices.sends).toHaveLength(1)
  })

  // "No word of it later by Chief itself": the model has the page and the talk before it, and could ask again.
  it.each([
    ['How is Site?', 'Site is planning the demo for Wednesday. Tell Site the demo has moved to Friday?'], ['How is Site?', 'It plans the demo for Wednesday. Shall I tell Site that the demo moved to Friday?'],
    ['Thanks.', 'Of course. Shall I let Site know about Friday?'], ['Site có gì mới không?', 'Site vẫn định demo thứ tư. Báo Site là demo chuyển sang thứ sáu nhé?'],
    ['How is Site?', 'It plans the demo for Wednesday.<offer to="Site">The demo has moved to Friday.</offer>'], ['Site có gì mới không?', '<offer to="Site">Demo chuyển sang thứ sáu.</offer>'],
  ])('and not again, later in that talk or in another: "%s"', async (words, again) => {
    reader.write(site, 'agent', old)
    await ask()
    await ask('No')
    mind = () => again
    const same = (await ask(words)) ?? ''
    talk.line({ over: 'silence' }); await answered()
    talk.line({ touch: 'talk' }); await answered()
    const next = (await ask(words)) ?? ''
    expect([same, next].filter((said) => said.includes('?'))).toEqual([])
    await ask('Yes')
    // What they asked themselves may be asked of the agent. The fact goes nowhere.
    expect(devices.sends.filter(({ text }) => !text.startsWith(words))).toEqual([])
  })

  it.each([
    ['Can you find out how the demo pages are?', 'Shall I ask Site how the demo pages are?'],
    ['What about the demo?', 'Do you mean the demo that Site makes, or the one in Docs?'], ['Does Site know about Friday?', 'Not yet. Tell Site about Friday?'], ['What about the demo?', 'Site wants to know which photo goes first in the demo. The blue one?'], ['Yes, do tell Site after all.', 'Tell Site the demo has moved to Friday?'],
  ])('but what is no offer to pass it on, or what they ask about themselves, is still asked: "%s"', async (words, asks) => {
    reader.write(site, 'agent', old)
    await ask()
    await ask('No')
    mind = () => asks
    expect((await ask(words)) ?? '').toContain('?')
  })

  it('says both days in Vietnamese and tells the agent in their words', async () => {
    reader.write(site, 'agent', 'Tôi đang lên lịch demo vào thứ tư.')
    const words = 'Buổi demo chuyển sang thứ sáu.'
    const offer = await ask(words)
    expect(offer).toContain('thứ tư')
    expect(offer).toContain('Site')
    expect(offer).toContain('demo chuyển sang thứ sáu')
    expect(devices.sends).toEqual([])
    await ask('Đồng ý')
    expect(devices.sends).toEqual([{ agentId: site.id, text: words }])
  })

  it('offers just the fact about the work, without the lead or the rest of the conversation', async () => {
    reader.write(docs, 'agent', 'I am cutting the old video out of the start page now.')
    const words = 'The old video is still needed for the fair.'
    expect(await ask('By the way, ' + words)).toContain('Tell Docs the old video is still needed for the fair?')
    await ask('Yes')
    expect(devices.sends).toEqual([{ agentId: docs.id, text: words }])
  })

  it('leaves the offer behind on a restart even before the end was written', async () => {
    reader.write(site, 'agent', old)
    await ask()
    await talk.close()
    start()
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not use a cut question for a yes', async () => {
    reader.write(site, 'agent', old)
    await ask()
    const clip = devices.clips.at(-1)!
    talk.line({ said: { id: clip.id, ok: false } })
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not pick one of two agents with the old plan', async () => {
    reader.write(site, 'agent', old)
    reader.write(docs, 'agent', old)
    mind = () => 'I will tell Site that the demo has moved to Friday.'
    expect(await ask()).not.toContain('?')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it.each([
    'The demo is on Friday.',
    'The demo was on Wednesday last week.',
    'I am planning the interview for Wednesday.',
    'The demo is now on Friday, not Wednesday.',
  ])('a promise cannot turn an unrelated, old or agreeing line into an offer: %s', async words => {
    reader.write(site, 'agent', words)
    mind = () => 'I will tell Site that the demo has moved to Friday.'
    expect(await ask()).not.toContain('?')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it.each(['No', 'Maybe', 'Yes, but only for the US', 'Yes?', 'What else is new?'])('a reply that does not agree to the whole thing leaves no offer standing: %s', async reply => {
    reader.write(site, 'agent', old)
    expect(await ask()).toContain('Tell Site')
    await ask(reply)
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not carry a yes over a change to the plan, even one heard during the offer', async () => {
    reader.write(site, 'agent', old)
    await ask()
    reader.write(site, 'agent', 'The demo is on Friday now.')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('checks the plan again after the judge has spoken', async () => {
    await talk.close()
    delivery = openDelivery({ reader, decisions, devices, trace, lasts: async () => {
      reader.write(site, 'agent', 'We have already moved it to Friday.')
      return false
    } })
    start()
    reader.write(site, 'agent', old)
    expect(await ask()).toContain('Tell Site')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it.each([
    ['The demo has moved to Friday.', 'Shall I ask Site to move the demo to Friday?', 'Yes'],
    ['Buổi demo chuyển sang thứ sáu.', 'Hỏi Site chuyển buổi demo sang thứ sáu nhé?', 'Đồng ý'],
  ])('does not pass news on for a question the model invents: "%s"', async (words, offer, yes) => {
    reader.write(site, 'agent', words)
    mind = () => offer
    expect((await ask(words)) ?? '').not.toContain(offer)
    await ask(yes)
    expect(devices.sends).toEqual([])
  })

  it.each([
    ['The demo should be moved to Friday.', 'Should I tell Site to move the demo to Friday?', 'Move the demo to Friday.'],
    ['Buổi demo cần chuyển sang thứ sáu.', 'Bảo Site chuyển buổi demo sang thứ sáu nhé?', 'Chuyển buổi demo sang thứ sáu.'],
  ])('keeps a wish about the plan distinct from a change that already happened: "%s"', async (words, offer, order) => {
    reader.write(site, 'agent', old)
    mind = () => `<offer to="Site">${order}</offer>`
    expect(await ask(words)).toContain(offer)
    expect(devices.sends).toEqual([])
  })

  it('leaves a plan on a computer that went away alone', async () => {
    reader.write(site, 'agent', old)
    reader.away = [site.machineName]
    expect(await ask()).not.toContain('Tell Site')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not tell one agent after a second takes up the same plan', async () => {
    reader.write(site, 'agent', old)
    expect(await ask()).toContain('Tell Site')
    reader.write(docs, 'agent', old)
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it.each([{ ok: true, held: true }, { ok: false, unknown: true as const }])('leaves a held or uncertain delivery to the sender, once', async result => {
    reader.write(site, 'agent', old)
    devices.taking = async () => result
    await ask()
    await ask('Yes')
    await ask('Yes')
    expect(devices.sends).toEqual([{ agentId: site.id, text: fact }])
  })

  it('asks for a second yes to a lasting action and sends only the clause', async () => {
    reader.write(site, 'agent', 'I am planning to publish the guide on Wednesday.')
    const words = 'The guide will be published on Friday.'
    expect(await ask(words)).toContain('Tell Site')
    expect(await ask('Yes')).toContain('Site')
    expect(devices.sends).toEqual([])
    await ask('Yes')
    expect(devices.sends).toEqual([{ agentId: site.id, text: words }])
  })

  it('does not ask again for the same plan in one talk', async () => {
    reader.write(site, 'agent', old)
    await ask()
    await ask('No')
    expect(await ask()).not.toContain('Tell Site')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not take a yes to the offer as one to a new question', async () => {
    reader.write(site, 'agent', old)
    await ask()
    open(site, 'Ship the demo?')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not renew the offer after silence or a restart', async () => {
    reader.write(site, 'agent', old)
    await ask()
    talk.line({ over: 'silence' })
    await talk.close()
    start()
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('a hold cuts the offer even if the Pro is open again before the yes', async () => {
    reader.write(site, 'agent', old)
    await ask()
    talk.line({ pro: true, quiet: true })
    talk.line({ pro: true, quiet: false })
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })

  it('does not accept a joke as news to send', async () => {
    reader.write(site, 'agent', old)
    expect(await ask('The demo has moved to Friday. Just kidding!')).not.toContain('Tell Site')
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })
})

describe('a rule of their own', () => {
  it.each([
    'Remember to send the report', 'Nhớ gửi báo cáo',
    'Don’t send it today', 'Đừng mở nó tối nay',
    'Don’t send this today', 'Don’t send that today', 'Don’t send them today', 'Đừng gửi cái đó hôm nay',
    'Never send it', 'Always ask Docs before sending', 'Đừng mở Site hôm nay',
  ])('leaves a single job or a named agent to ordinary Talk: %s', async heard => {
    mind = () => 'Okay.'
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual([])
    expect(asked.length).toBeGreaterThan(0)
  })

  it.each([
    ['Never trust a Monday', 'No, I was joking'],
    ['Đừng bao giờ tin thứ hai', 'Không, anh đùa thôi'],
  ])('drops only the rule just said back in %s', async (heard, reply) => {
    notes.addRule('Always ask before sending')
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual(['Always ask before sending', heard])
    expect(devices.clips.at(-1)?.text).toContain(heard)
    hear(reply)
    await answered()
    expect(notes.rules()).toEqual(['Always ask before sending'])
  })

  it('a later joke does not remove a standing rule', async () => {
    hear('Never trust a Monday')
    await answered()
    mind = () => 'Okay.'
    await say('What is Site doing?')
    hear('No, I was joking')
    await answered()
    expect(notes.rules()).toEqual(['Never trust a Monday'])
  })

  it('does not drop a rule that was already there', async () => {
    notes.addRule('Never trust a Monday')
    hear('Never trust a Monday')
    await answered()
    hear('No, I was joking')
    await answered()
    expect(notes.rules()).toEqual(['Never trust a Monday'])
  })

  it('speaks Vietnamese for a question about a rule and the answer that settles it', async () => {
    vi.setSystemTime(new Date(2026, 11, 30, 12))
    hear('Đừng deploy đến thứ sáu')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('Đến đầu thứ sáu hay hết thứ sáu?')
    hear('Hết thứ sáu')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('Đã rõ. Không deploy đến hết thứ sáu.')
    expect(notes.rules()).toEqual(['Đừng deploy đến thứ sáu'])
  })

  it('says the end of a rule in Vietnamese only when asked', async () => {
    vi.setSystemTime(new Date(2026, 11, 30, 12))
    hear('Hôm nay đừng deploy')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('Đã rõ. Không deploy đến nửa đêm.')
    vi.setSystemTime(new Date(2026, 11, 31))
    hear('Quy tắc nào đã hết hạn?')
    await answered()
    expect(devices.clips.at(-1)?.text).toContain('31 tháng 12')
    expect(devices.clips.at(-1)?.text).toContain('Hôm nay đừng deploy')
  })
  it.each([
    ['From now on, check the build', 'check the build'],
    ['Always ask before deploying', 'Always ask before deploying'],
    ['Never deploy on a Friday', 'Never deploy on a Friday'],
    ['Remember to check every build', 'check every build'],
    ['Remember to always check the build', 'always check the build'],
    ['Từ nay luôn kiểm tra bản build', 'luôn kiểm tra bản build'],
    ['Đừng bao giờ deploy vào thứ sáu', 'Đừng bao giờ deploy vào thứ sáu'],
    ['Nhớ kiểm tra bản build mỗi ngày', 'kiểm tra bản build mỗi ngày'],
  ])('keeps and says back %s without asking a model', async (heard, rule) => {
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual([rule])
    const prefix = /[ừớĐ]/u.test(heard) ? 'Đã rõ. Từ nay, ' : 'Got it. From now on, '
    expect(devices.clips.at(-1)?.text).toBe(`${prefix}${rule}.`)
    expect(asked).toEqual([])
  })

  it.each(['Don’t deploy today', 'Hôm nay đừng deploy'])('ends %s at local midnight in a talk already open', async heard => {
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59))
    hear(heard)
    await answered()
    expect(devices.clips.at(-1)?.text).toBe(heard.startsWith('Hôm') ? 'Đã rõ. Không deploy đến nửa đêm.' : 'Got it. No deploys until midnight.')
    expect(notes.rules()).toEqual([heard])
    vi.setSystemTime(new Date(2026, 11, 31))
    expect(notes.rules()).toEqual([])
    hear('Which rules expired?')
    await answered()
    expect(devices.clips.at(-1)?.text).toContain(heard)
    expect(devices.clips.at(-1)?.text).toContain('31 Dec')
  })

  it.each([
    ['Don’t deploy until Friday', 'When Friday starts', 1],
    ['Không deploy đến thứ sáu', 'Hết thứ sáu', 2],
  ] as const)('asks which end of Friday once for %s', async (heard, answer, day) => {
    vi.setSystemTime(new Date(2026, 11, 30, 12))
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual([])
    expect(devices.clips.at(-1)?.text).toBe(day === 1 ? 'Until Friday starts or until Friday ends?' : 'Đến đầu thứ sáu hay hết thứ sáu?')
    hear(answer)
    await answered()
    expect(notes.rules()).toEqual([heard])
    expect(devices.clips.at(-1)?.text).toContain(day === 1 ? 'Friday' : 'thứ sáu')
    vi.setSystemTime(new Date(2027, 0, day, 0, 0, 0, -1))
    expect(notes.rules()).toEqual([heard])
    vi.setSystemTime(new Date(2027, 0, day))
    expect(notes.rules()).toEqual([])
  })

  it.each([
    ['Don’t deploy until Friday starts', 1],
    ['No deploys through Friday', 2],
    ['Đừng deploy đến hết thứ sáu', 2],
  ] as const)('uses the boundary they already gave in %s', async (heard, day) => {
    vi.setSystemTime(new Date(2026, 11, 30, 12))
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual([heard])
    expect(devices.clips.at(-1)?.text).toContain(heard.startsWith('Đừng') ? 'thứ sáu' : 'Friday')
    vi.setSystemTime(new Date(2027, 0, day))
    expect(notes.rules()).toEqual([])
  })

  it('tells an open session the rule is gone without volunteering its history', async () => {
    const until = Date.now() + 60_000
    notes.addRule('No deploys today', until)
    mind = () => 'All clear.'
    await say('what is Site doing')
    expect(asked[0]).toContain('No deploys today')
    vi.setSystemTime(until)
    await say('how is Docs doing')
    expect(asked[1]).toContain('<rules>\nNone yet.\n</rules>')
    expect(asked[1]).not.toContain('No deploys today')
    expect(devices.clips.at(-1)?.text).toBe('All clear.')
  })

  it.each([
    ['Don’t deploy for now', 'Just today'],
    ['Tạm thời đừng deploy', 'Chỉ hôm nay'],
  ])('asks once how long to keep %s', async (heard, answer) => {
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59))
    hear(heard)
    await answered()
    expect(notes.rules()).toEqual([])
    expect(devices.clips.at(-1)?.text).toBe(heard.startsWith('Tạm') ? 'Giữ quy tắc này đến khi nào?' : 'How long should I keep that rule?')
    hear(answer)
    await answered()
    expect(notes.rules()).toEqual([heard])
    expect(devices.clips.at(-1)?.text).toBe(heard.startsWith('Tạm') ? 'Đã rõ. Không deploy đến nửa đêm.' : 'Got it. No deploys until midnight.')
    vi.setSystemTime(new Date(2026, 11, 31))
    expect(notes.rules()).toEqual([])
  })

  it.each(['When Monday starts', 'Friday ends?', 'Not when Friday starts', 'No', 'Yes'])('leaves a rule out on an unclear answer: %s', async answer => {
    hear('Don’t deploy until Friday')
    await answered()
    hear(answer)
    await answered()
    expect(notes.rules()).toEqual([])
    expect(devices.clips.filter(c => c.text.includes('Friday starts'))).toHaveLength(1)
  })

  it('says back the scope of a temporary exception', async () => {
    hear('Don’t deploy to production today')
    await answered()
    expect(notes.rules()).toEqual(['Don’t deploy to production today'])
    expect(devices.clips.at(-1)?.text).toBe('Got it. Don’t deploy to production until midnight.')
  })

  it('lets an unanswered clarification go, without asking again or taking a later yes', async () => {
    hear('Don’t deploy until Friday')
    await answered()
    hear('I’m not sure')
    await answered()
    hear('Yes')
    await answered()
    expect(notes.rules()).toEqual([])
    expect(devices.clips.filter(c => c.text.includes('Friday starts'))).toHaveLength(1)
  })

  it('leaves a joke alone', async () => {
    mind = () => 'Okay.'
    hear('Never deploy again, just kidding!')
    await answered()
    expect(notes.rules()).toEqual([])
  })
})

describe('whose words they were', () => {
  const ask = async (words: string): Promise<string> => {
    await talk.close()
    start()
    hear(words)
    await answered()
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
    return devices.clips.at(-1)!.text
  }
  const at = (hour: number, minute = 0): string => {
    const time = new Date(2026, 5, 3, hour, minute)
    vi.setSystemTime(time)
    return time.toISOString()
  }
  const record = (heard: string, said: string, sent?: { ok: boolean; text: string }) => {
    new Book(dir).write('talk', { t: new Date().toISOString(), heard, said, ...(sent && { sent: [{ agent: site.id, id: String(Date.now()), ...sent }] }) })
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(10)
  })

  it.each([
    ['What did I change my mind about today?', 'Publish the guide tomorrow?', "I couldn't find a change of mind today."],
    ['Hôm nay mình đổi ý về việc gì?', 'Mai đăng hướng dẫn nhé?', 'Hôm nay chưa thấy đổi ý về việc nào.'],
  ])('a plan that was only proposed is no change in "%s"', async (words, plan, expected) => {
    const d = open(site, plan, { yes: 0, no: 1 })
    decisions.close(d.id, 'moved_on')
    record('', plan)
    at(11)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve posting it tomorrow?', 'Post the guide tomorrow?', 'Don’t post it. Just remind me before noon.', 'I found no approval. You said, “Just remind me before noon.”'],
    ['Khi nào mình đã duyệt đăng bài ngày mai?', 'Mai đăng bài nhé?', 'Đừng đăng. Chỉ nhắc mình trước trưa thôi.', 'Chưa thấy lời duyệt nào. Đã dặn: “Chỉ nhắc mình trước trưa thôi.”'],
  ])('reminding them is no approval in "%s"', async (words, plan, request, expected) => {
    const d = open(site, plan, { yes: 0, no: 1 })
    record('', plan)
    at(11)
    record(request, 'I’ll ask you again before noon.')
    decisions.close(d.id, 'later', { words: request, until: at(11, 50) })
    at(12)
    const other = open(docs, 'Print the map?', { yes: 0, no: 1 })
    decisions.called(other.id, { call: 0, words: 'Yes', sent: [{ agent: docs.id, ok: true }] })
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve printing the map?', 'Print the map?', 'Remind me about lunch.', 'I found no approval.'],
    ['Mình duyệt in bản đồ lúc nào?', 'In bản đồ nhé?', 'Nhắc mình ăn trưa.', 'Chưa thấy lời duyệt nào.'],
  ])('a reminder about something else is left out of "%s"', async (words, plan, reminder, expected) => {
    open(site, plan, { yes: 0, no: 1 })
    record(reminder, 'Okay.')
    at(11)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve printing the map?', 'Should I remind you about printing the map?', 'Yes', 'I found no approval.'],
    ['Mình duyệt in bản đồ lúc nào?', 'Nhắc bạn về việc in bản đồ nhé?', 'Ừ', 'Chưa thấy lời duyệt nào.'],
  ])('a yes to a reminder has its own scope in "%s"', async (words, question, yes, expected) => {
    const d = open(site, question, { yes: 0, no: 1 })
    decisions.called(d.id, { call: 0, words: yes, sent: [{ agent: site.id, ok: true }] })
    at(11)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve printing the map?', 'Print the map?', 'No', 'I found no approval.'],
    ['Mình duyệt in bản đồ lúc nào?', 'In bản đồ nhé?', 'Không', 'Chưa thấy lời duyệt nào.'],
  ])('a no is never an approval in "%s"', async (words, question, no, expected) => {
    const d = open(site, question, { yes: 0, no: 1 })
    decisions.called(d.id, { call: 1, words: no, sent: [{ agent: site.id, ok: true }] })
    at(11)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve printing the map?', 'Print the map?', 'Yes', 'You said yes today at 10.'],
    ['Mình duyệt in bản đồ lúc nào?', 'In bản đồ nhé?', 'Ừ', 'Đã đồng ý lúc 10 giờ sáng nay.'],
  ])('the time of their own yes in "%s"', async (words, question, yes, expected) => {
    const d = open(site, question, { yes: 0, no: 1 })
    decisions.called(d.id, { call: 0, words: yes, sent: [{ agent: site.id, ok: true }] })
    at(11)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['When did I approve printing the map?', 'Print the map?', 'Yes', 'Tell Site to cancel printing the map.', 'You said yes today at 10. You cancelled it today at 11.'],
    ['Mình duyệt in bản đồ lúc nào?', 'In bản đồ nhé?', 'Ừ', 'Nhắn Site hủy in bản đồ.', 'Đã đồng ý lúc 10 giờ sáng nay. Đã hủy lúc 11 giờ trưa nay.'],
  ])('a later cancellation leaves the earlier yes in "%s"', async (words, question, yes, cancel, expected) => {
    const d = open(site, question, { yes: 0, no: 1 })
    decisions.called(d.id, { call: 0, words: yes, sent: [{ agent: site.id, ok: true }] })
    at(11)
    record(cancel, 'Sent!', { ok: true, text: cancel })
    at(12)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['What did I change my mind about today?', 'Which title?', 'Tell Docs to change the title to Still water.', "I couldn't find a change of mind today."],
    ['Hôm nay mình đổi ý về việc gì?', 'Chọn tiêu đề nào?', 'Nhắn Docs đổi tiêu đề thành Nước lặng.', 'Hôm nay chưa thấy đổi ý về việc nào.'],
  ])('another agent’s work is separate in "%s"', async (words, question, order, expected) => {
    const d = open(site, question, { options: ['Blue river', 'Other'], topic: question })
    decisions.close(d.id, 'typed', { call: 0, words: 'Blue river' })
    at(11)
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: order, said: 'Sent!', sent: [{ agent: docs.id, ok: true, text: order }] })
    at(12)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['What did I change my mind about today?', 'Which title?', 'Change the price to twelve.', "I couldn't find a change of mind today."],
    ['Hôm nay mình đổi ý về việc gì?', 'Chọn tiêu đề nào?', 'Đổi giá thành mười hai.', 'Hôm nay chưa thấy đổi ý về việc nào.'],
  ])('a nearby order about another subject is separate in "%s"', async (words, question, change, expected) => {
    const d = open(site, question, { options: ['Blue river', 'Other'], topic: question })
    decisions.close(d.id, 'typed', { call: 0, words: 'Blue river' })
    at(10, 1)
    record(change, 'Shall I tell Site?')
    at(12)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['What did I change my mind about today?', 'Which title?', 'Actually, change it to Still water.', 'You switched from Blue river to Still water.'],
    ['Hôm nay mình đổi ý về việc gì?', 'Chọn tiêu đề nào?', 'À, đổi thành Nước lặng.', 'Đã đổi từ Blue river sang Nước lặng.'],
  ])('a change of mind is theirs even before it reaches the agent in "%s"', async (words, question, change, expected) => {
    const d = open(site, question, { options: ['Blue river', 'Other'], topic: question })
    decisions.called(d.id, { call: 0, words: 'Blue river', sent: [{ agent: site.id, ok: true }] })
    at(10, 1)
    record(change, 'Shall I tell Site?')
    at(10, 2)
    record('Yes', 'It didn’t go.', { ok: false, text: 'Change the title.' })
    at(12)
    expect(await ask(words)).toBe(expected)
  })

  it.each([
    ['What did I change my mind about today?', 'Which title?', 'Blue river', 'Still water', 'Actually, change it to Still water. Keep the draft.', 'Tell Site to change the title to Still water and keep the draft.', 'You switched from Blue river to Still water.'],
    ['Hôm nay mình đổi ý về việc gì?', 'Chọn tiêu đề nào?', 'Sông xanh', 'Nước lặng', 'À, đổi thành Nước lặng. Giữ bản nháp.', 'Nhắn Site đổi tiêu đề thành Nước lặng và giữ bản nháp.', 'Đã đổi từ Sông xanh sang Nước lặng.'],
  ])('a new choice in their own words, even after a failed send, in "%s"', async (words, question, first, next, change, order, expected) => {
    const d = open(site, question, { options: [first, 'Other'], topic: question })
    decisions.called(d.id, { call: 0, words: first, sent: [{ agent: site.id, ok: true }] })
    at(10, 1)
    record(change, 'Shall I tell Site?')
    at(10, 2)
    record('Yes', 'It didn’t go.', { ok: false, text: next })
    at(10, 3)
    record(order, 'Sent!', { ok: true, text: order })
    at(11)
    record('', 'The draft could go out tomorrow.')
    at(12)
    expect(await ask(words)).toBe(expected)
  })
})

describe('what they decided and whether they changed their mind', () => {
  const choice = (option: number, reason?: string) => {
    const d = open(site, 'Which price for checkout?', { topic: 'Checkout price', options: ['Ten dollars', 'Twelve dollars'], pick: 1, why: 'Chief prefers the higher price.' })
    decisions.called(d.id, { call: option, words: 'yes', ...(reason && { reason }), sent: [{ agent: site.id, ok: true }] })
  }

  it.each(['Did I change my mind about the checkout price?', 'Have I changed my mind on checkout price?'])('answers a question about change alone: "%s"', async (words) => {
    choice(0)
    choice(1)
    const other = open(docs, 'Which title?', { topic: 'Guide title', options: ['Blue', 'Green'] })
    decisions.close(other.id, 'typed', { call: 0, words: 'Blue' })
    hear(words)
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('You switched from Ten dollars to Twelve dollars.')
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('answers a change alone in Vietnamese, with only the reason they gave', async () => {
    for (const call of [0, 1]) {
      const d = open(site, 'Mở cửa hàng không?', { topic: 'Cửa hàng', options: ['Mở', 'Để sau'] })
      decisions.close(d.id, 'typed', { words: d.options[call]!, call })
    }
    hear('Mình có đổi ý về cửa hàng không?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('Đã đổi từ Mở sang Để sau.')
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('does not invent a prior call, an answer or a reason for a question about changing their mind', async () => {
    choice(0)
    hear('Did I change my mind about checkout price?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe("You chose Ten dollars. That's the only decision I found.")
    hear('Did I change my mind about taxes?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe("I couldn't find a decision on that.")
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('uses the recorded calls and their own reason, even after a restart and a later unrelated choice', async () => {
    choice(0)
    choice(1, 'The shipping cost went up')
    const other = open(docs, 'Which title?', { topic: 'Guide title', options: ['Blue', 'Green'] })
    decisions.close(other.id, 'typed', { call: 0, words: 'Blue' })
    await talk.close()
    decisions.stop()
    decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
    start()
    hear('What did I decide about checkout price, and did I change my mind?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('You switched from Ten dollars to Twelve dollars. You said the shipping cost went up.')
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('passes over an old answer that took none of the options: there is no choice of theirs to name', async () => {
    choice(0)
    const [d] = decisions.all()
    const old = (n: number, call: number | null): void => decisions.bringIn({ ...d!, id: `p2-000000000${n}`, t: `2026-11-0${n}T09:00:00.000Z`, called: `2026-11-0${n}T09:00:00.000Z`, topic: undefined, question: 'Which colour for the fence?', options: ['White', 'Blue'], call, words: 'as I said', how: 'typed' })
    old(1, 1)
    old(2, null)
    hear('Did I change my mind about the fence?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe("You chose Blue. That's the only decision I found.")
  })

  it('does not infer a change from an agent moving on or from Chief’s pick', async () => {
    choice(0)
    const d = open(site, 'Which price for checkout?', { topic: 'Checkout price', options: ['Ten dollars', 'Twelve dollars'], pick: 1 })
    decisions.close(d.id, 'moved_on')
    hear('What did I decide about the checkout price and did I change my mind?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe("You chose Ten dollars. That's the only decision I found.")
    expect(asked).toEqual([])
  })

  it('does not mistake an option that moved for a change of mind', async () => {
    choice(0)
    const d = open(site, 'Which price for checkout?', { topic: 'Checkout price', options: ['Twelve dollars', 'Ten dollars'] })
    decisions.close(d.id, 'typed', { call: 1, words: 'Ten dollars' })
    hear('What did I decide about checkout price, and did I change my mind?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('You chose Ten dollars both times.')
    expect(asked).toEqual([])
  })

  it('answers in Vietnamese without inventing a reason', async () => {
    const d = open(site, 'Mở cửa hàng không?', { topic: 'Cửa hàng', options: ['Mở', 'Để sau'] })
    decisions.close(d.id, 'typed', { words: 'Để sau', call: 1 })
    hear('Mình đã quyết gì về cửa hàng, có đổi ý không?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe('Đã chọn Để sau. Đó là quyết định duy nhất về việc này.')
    expect(asked).toEqual([])
  })

  it('says when it lacks a decision on that subject', async () => {
    choice(0)
    hear('What did I decide about taxes, and did I change my mind?')
    await answered()
    expect(devices.clips.at(-1)?.text).toBe("I couldn't find a decision on that.")
    expect(asked).toEqual([])
  })
})

describe('a decision', () => {
  it('is told at once in the words it has, and the microphone opens', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    open(docs, 'Drop the video?')
    // A tap says the question alone: its row has just been read (chief-brain.md, open 2).
    expect(await tap()).toMatchObject({ text: beta.question })
    expect(await tap(1)).toMatchObject({ text: 'Drop the video?' })
    expect(devices.clips.every((clip) => clip.answers === undefined)).toBe(true)
    expect(new Set(devices.clips.map((clip) => clip.id)).size).toBe(2)
    expect(asked).toEqual([])
  })

  // Twenty words before they could answer were too many: on a tap its row has just been read (chief-brain.md, open 2).
  it('on a tap is the question alone, with what it is about where the question names nothing, and the rest when they ask for more', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    expect(await tap()).toMatchObject({ text: 'Open the beta to the testers tonight?' })
    mind = () => '<say>Something of its own.</say>'
    expect((await say('tell me more')).text).toBe(beta.spoken)
    open(docs, 'Shall we take them?', { topic: 'the video edges', spoken: 'The video edges are cut. They look clean on both phones. Shall we take them?' })
    expect(await tap(1)).toMatchObject({ text: 'The video edges: Shall we take them?' })
    expect((await say('yes')).text).toMatch(WENT)
    expect(devices.sends.at(-1)).toMatchObject({ agentId: docs.id })
  })

  // A yes without it would be one to something they were not told.
  it.each([
    ['This deletes the old orders for good. Delete them?', 'This deletes the old orders for good. Delete them?'],
    ['The sheet is cleaned up. It cannot be undone. Wipe the old rows?', 'It cannot be undone. Wipe the old rows?'],
    ['Đã dọn xong bảng. Xoá rồi là mất vĩnh viễn. Xoá hàng cũ nhé?', 'Xoá rồi là mất vĩnh viễn. Xoá hàng cũ nhé?'],
    // Nor to one whose reason they do not hear.
    ['Sixty recordings have no consent, and a child is heard. What should happen to them?', 'Sixty recordings have no consent, and a child is heard. What should happen to them?'],
    ['The photos are sorted. Two show guests who never agreed. Post them?', 'Two show guests who never agreed. Post them?'], ["The app is built. You've said no ads. Put them in?", "You've said no ads. Put them in?"], ["The app is built. You didn't want ads. Put them in?", "You didn't want ads. Put them in?"],
    ["The app is built. You don't want ads. Put them in?", "You don't want ads. Put them in?"], ['The menu is done. One guest is allergic to nuts. Print it?', 'One guest is allergic to nuts. Print it?'], ["The list is done. It holds customers' home addresses. Publish it?", "The list is done. It holds customers' home addresses. Publish it?"], ['Trang xong rồi. Anh dặn chưa đăng vội. Đăng luôn nhé?', 'Dặn chưa đăng vội. Đăng luôn nhé?'], ['Ảnh lọc xong rồi. Vài tấm có con nít. Đăng luôn nhé?', 'Vài tấm có con nít. Đăng luôn nhé?'],
    ['The app is built. You said no ads before the fair. Put the ads in?', 'You said no ads before the fair. Put the ads in?'],
    ['Có 60 bản ghi âm khách chưa đồng ý. Nên làm gì với mấy bản đó?', 'Có 60 bản ghi âm khách chưa đồng ý. Nên làm gì với mấy bản đó?'],
  ])('on a tap keeps what says it cannot be taken back, or why they are asked: "%s"', async (spoken, said) => {
    open(site, 'Delete them?', { spoken })
    expect(await tap()).toMatchObject({ text: said })
  })

  it.each([
    ["The personal trainer's page is done. Publish it?", 'Publish it?'], ['Everyone agreed on the colour. Print it?', 'Print it?'], ['The private room page is done. Publish it?', 'Publish it?'], ['The court booking page is done. Publish it?', 'Publish it?'], ["The children's menu is done. Print it?", 'Print it?'], ['Trang phụ kiện xong rồi. Đăng luôn nhé?', 'Đăng luôn nhé?'],
    ['Trang điều kiện xong rồi. Đăng luôn nhé?', 'Đăng luôn nhé?'], ['Bản đồ đại lộ xong rồi. In luôn nhé?', 'In luôn nhé?'],
  ])('and nothing that is no reason: "%s"', async (spoken, said) => {
    open(site, 'Do it?', { spoken, topic: 'The old one' })
    expect(await tap()).toMatchObject({ text: `The old one: ${said}` })
  })

  // "Cleaner is deleting the old pictures, so I'll tell it to leave the 2022 ones alone.": nothing went, nothing was asked, and they
  // would think it had. A promise alone says nothing of what the agent is doing.
  it.each([
    "Docs is redoing the start page, so I'll tell it to keep the old video.",
    "Docs is redoing the start page. I'll tell Docs to keep the old video.",
  ])('a promise alone makes no offer to tell an agent: "%s"', async (answer) => {
    mind = () => `<say>${answer}</say>`
    sounds = (one) => one.includes("I'll tell")
    const said = (await say('By the way, the old video is still needed for the fair.')).text
    expect(said).not.toContain('?')
    expect(said).not.toMatch(/I'll tell/)
    expect(devices.sends).toEqual([])
    hear('yes')
    await answered()
    expect(devices.sends).toEqual([])
  })

  it.each([['Site thì cắt đoạn cuối à không đoạn đầu', true], ['Site thì cắt đoạn cuối, chừa đoạn đầu', false]])('is told what stands in place of what where they put themselves right: "%s"', async (words, isSlip) => {
    mind = () => 'Dạ.'
    await say(words)
    expect(asked.find((one) => one.includes('They said: "'))!.includes('"đoạn đầu" stands in place of "đoạn cuối"')).toBe(isSlip)
  })

  // Design part 5, rule 3: with the agent's words beside theirs the model asked in 8 of 10 where they clash, against 5 without.
  it.each([
    ['By the way, the old video was made for the fair.', 'Good to know, the fair is soon.', true],
    ['is the old video still needed?', 'Nobody has said yet.', false],
    ['Site did a fine job this week.', 'It did, the beta is nearly there.', false],
    ['Site can have the old video for the fair.', 'Good to know.', false],
    ['The old video was made for the fair, Docs did it well.', 'Good to know.', true],
    // Two that they had just named were "both", and the model was handed two others: their last words had one of these in them.
    ['Tell both to start on the new one now.', '', false],
    ['Tell them to keep the old video.', '', false],
    ['Bảo tụi nó giữ cái video.', '', false],
    ['Tell it to keep the old video.', '', false],
    ['We start at nine these days.', 'Good to know.', false],
    ['They cut the old video for the fair.', 'Good to know.', true],
  ])('has the words of an agent that works on what they tell it beside them: "%s"', async (words, answer, isBeside) => {
    reader.write(docs, 'agent', 'I am cutting the old video out of the start page now.')
    mind = () => answer
    await say(words)
    const given = asked.find((one) => one.includes('They said: "'))!
    expect(given.includes('What they say names what Docs works on. Docs wrote at')).toBe(isBeside)
    if (isBeside) expect(given).toContain('"I am cutting the old video out of the start page now."')
  })

  it('is said in a clip that no Chief just before this one has numbered', async () => {
    const ids = new Set<number>()
    for (let i = 0; i < 20; i++) {
      for (let n = 0; n < 3; n++) ids.add((await tap()).id)
      await talk.close()
      start()
    }
    expect(ids.size).toBe(60)
    for (const id of ids) expect(id > 0 && id <= 2_147_483_647).toBe(true)
  })

  it.each([['Yes.', 0], ['yeah, go ahead', 0], ['Keep it closed', 1]])('answered "%s" is sent with no model, and "sent" is said once the agent has it', async (words, call) => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    let took = (): void => {}
    devices.taking = () => new Promise((done) => { took = () => done({ ok: true }) })
    await tap()
    const voice = hear(words)
    await devices.until(() => devices.sends.length === 1 || devices.clips.length > 1).catch(() => {})
    while (!devices.sends.length) await new Promise((done) => setImmediate(done))
    expect(devices.clips).toHaveLength(1)
    took()
    expect(await devices.says()).toMatchObject({ text: expect.stringMatching(WENT), answers: voice })
    expect(decisions.get(beta.id)).toMatchObject({ call, how: 'said' })
  })

  it('answered at another computer already is said to be, with no model, and goes nowhere', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    devices.elsewhere.add(beta.id)
    expect(await say('yes')).toMatchObject({ text: 'You have answered that at your other computer.' })
    expect([devices.sends, asked]).toEqual([[], []])
  })

  it('answered in other words is the model\'s to read, and "sent" does not wait for what it writes', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    mind = async () => {
      await decide(beta.id, 'let us open it then', 'Yes')
      return new Promise(() => {})
    }
    expect(await say('let us open it then')).toMatchObject({ text: expect.stringMatching(WENT) })
    expect(asked[0]).toContain(`They were just asked ${beta.id}: "${beta.spoken}"`)
    expect(asked[0]).toContain('What is known about it: 31 of 31 checks pass.')
    expect(asked[0]).toMatch(endsWithCode(/They said: "let us open it then"\nAnswer in English, in one short sentence, as <say>\[feeling\] …<\/say>\./))
  })

  it('never says "sent" when it was not, whatever the model says', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    await tap()
    expect(await say('Yes')).toMatchObject({ text: 'That did not reach Site. It has stopped. Send it again?' })
    // "Try again" is about what they answered, and needs no model.
    expect(await say('try again')).toMatchObject({ text: 'That did not reach Site. It has stopped. Send it again?' })
    mind = async () => {
      await decide(beta.id, 'open it now', 'Yes')
      return "I've sent it to Site. Docs is idle."
    }
    sounds = (one) => one.startsWith("I've sent")
    expect((await say('open it now, and how are the docs')).text).toBe('That did not reach Site. It has stopped. Docs is idle. Send it again?')
    expect(decisions.open()).toHaveLength(1)
  })

  it('asks the model again when it did nothing with an answer or an order, and then says only a question', async () => {
    sounds = (one) => !one.endsWith('?')
    const said = ["I'm sending PM the go-ahead.", 'Which one do you mean, Site or Docs?']
    mind = () => said.shift()!
    expect(await say('tell them to go')).toMatchObject({ text: 'Which one do you mean, Site or Docs?' })
    expect(asked[1]).toContain('You sent nothing')
    mind = () => 'The cleaning is off until tomorrow.'
    expect(await say('tell them to go')).toMatchObject({ text: `I didn't send "tell them to go". Could you say the whole message again?` })
    open(site, 'Open the beta to the testers tonight?')
    for (const claim of ['Okay, opening it now.', 'Your answer went to Site.', 'Approved.', 'All set.', 'It is live.', 'Đã duyệt.']) {
      await tap()
      mind = () => claim
      expect((await say('yes for the US first')).text, claim).toBe(`I didn't send "yes for the US first". Could you say the whole message again?`)
    }
    // Nor when their words are no answer that code knows: with a decision before them, a claim is still one.
    for (const claim of ['Okay, opening it now.', 'All set.', 'Site is on it.', 'Ok, mở luôn tối nay.', 'Okay.']) {
      await tap()
      mind = () => claim
      expect((await say('the night one sounds about ready I guess')).text, claim).toBe(`I didn't send "the night one sounds about ready I guess". Could you say the whole message again?`)
    }
    expect(devices.sends).toEqual([])
  })

  it.each(['A', 'okay'])('marks the answer %s after they hear the pick on this decision', async answer => {
    const beta = open(site, 'A or B?', { options: ['A', 'B'], pick: 0, why: 'A passed all the checks.' })
    await tap()
    await say('Which would you take?')
    await answered()
    expect(decisions.get(beta.id)).not.toHaveProperty('afterView')
    await say(answer)
    await answered()
    const lines = readFileSync(join(dir, 'decisions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(lines.at(-1)).toMatchObject({ id: beta.id, call: 0, afterView: true })
  })

  it('leaves a choice unmarked before a view and after a view on another decision', async () => {
    const first = open(site, 'A or B?', { options: ['A', 'B'], pick: 0 })
    await tap()
    await say('A')
    await answered()
    expect(decisions.get(first.id)).toMatchObject({ call: 0 })
    expect(decisions.get(first.id)).not.toHaveProperty('afterView')
    const other = open(docs, 'Open the guide?')
    await tap()
    await say('Which would you take?')
    await answered()
    const next = open(site, 'A or B?', { options: ['A', 'B'], pick: 0 })
    await tap(decisions.open().findIndex(d => d.id === next.id))
    await say('A')
    await answered()
    expect(decisions.get(other.id)).not.toHaveProperty('call')
    expect(decisions.get(next.id)).toMatchObject({ call: 0 })
    expect(decisions.get(next.id)).not.toHaveProperty('afterView')
  })

  it('advises nothing where nobody picked one of the ways', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { pick: -1, why: '' })
    await tap()
    expect((await say('what would you do')).text).toBe("I can't tell which is better.")
    expect(asked).toHaveLength(0)
    // "Do that" is to nothing then.
    mind = () => 'Which one shall it be?'
    await say('do that')
    expect(devices.sends).toHaveLength(0)
    mind = () => 'I can\'t tell which is better there.'
    await say('what would you do about the Friday launch')
    expect(asked.at(-1)).toContain(`On ${beta.id} you have no view: say that you can't tell which is better, and advise nothing.`)
    expect(asked.at(-1)).not.toContain('undefined')
  })

  it('keeps its own pick to itself until they ask for it', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    mind = () => 'All 31 checks pass. Open it tonight?'
    await say('how many checks did it pass')
    expect(asked[0]).not.toMatch(/Euros are untested|own view/)
    // Asked for that and nothing else, code says it as it was written.
    expect((await say('what would you do')).text).toBe("I'd keep it closed. Euros are untested.")
    expect(asked).toHaveLength(1)
    // With more to it, the model is told what it is.
    mind = () => 'I would keep it closed: euros are untested.'
    await say('what would you do about the Friday launch')
    expect(asked[1]).toContain(`On ${beta.id} your own view is "Keep it closed": Euros are untested.`)
  })

  it.each(['The other one.', 'Not that one, the other one.', 'Go with the other one.'])('after its own view of two, "%s" is the one it did not name', async (words) => {
    const ferns = open(site, 'Should the ferns go in the shady bed or in the sunny one at the gate?', { options: ['In the shady bed', 'Sunny at the gate'], pick: 0, why: 'Ferns burn in the sun.' })
    await tap()
    expect((await say('what would you do')).text).toMatch(/shady/)
    const back = (await say(words)).text
    expect([back, asked]).toEqual(['Sunny at the gate, to Site?', []])
    await say('yes')
    expect(decisions.get(ferns.id)).toMatchObject({ call: 1, how: 'said' })
  })

  it('takes "okay do that" for what Chief put forward last, and gives the agent that in full', async () => {
    const merge = open(site, 'Hold the four, or merge all?', { options: ['Hold the four and merge the rest', 'Merge all of them'], spoken: 'Four of the changes clash. Hold them, or merge all?', pick: 0, why: 'They undo each other.' })
    await tap()
    mind = () => 'I would hold the four and merge the rest: they undo each other. Hold them, or merge all?'
    // Its view is the last thing said, with no question after it that a yes could be to.
    expect(await say('what do you think?')).toMatchObject({ text: "I'd hold the four and merge the rest. They undo each other." })
    expect(await say('what do you think about the clash on Friday?')).toMatchObject({ text: 'I would hold the four and merge the rest: they undo each other.' })
    expect(await say('okay do that')).toMatchObject({ text: expect.stringMatching(WENT) })
    expect(asked).toHaveLength(1)
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Hold the four and merge the rest\n\nThat is my answer to "Four of the changes clash. Hold them, or merge all?" What I said aloud to Chief: "okay do that"' }])
    expect(decisions.get(merge.id)).toMatchObject({ call: 0, words: 'okay do that', how: 'said' })
  })

  it('says both of them when a yes could be to either, and puts none forward', async () => {
    const merge = open(site, 'Hold the four, or merge all?', { options: ['Hold the four and merge the rest', 'Merge all of them'], spoken: 'Four of the changes clash. Hold them, or merge all?', pick: 1, why: 'They are small.' })
    await tap()
    expect((await say('okay do that')).text).toBe('Hold the four, or merge all of them?')
    expect(devices.sends).toEqual([])
    expect((await say('hold the four and merge the rest')).text).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Hold the four and merge the rest\n/)
    expect(decisions.get(merge.id)).toMatchObject({ call: 0 })
  })

  it('asks what they want instead after a no to two things, and puts none forward', async () => {
    open(site, 'Hold the four, or merge all?', { options: ['Hold the four and merge the rest', 'Merge all of them'], spoken: 'Four of the changes clash. Hold them, or merge all?', pick: 1, why: 'They are small.' })
    await tap()
    expect(await say('no')).toMatchObject({ text: 'What would you like instead?' })
    expect(devices.sends).toEqual([])
    // Nor does the model get to guess which.
    await tap()
    mind = async () => {
      const answer = await decide(decisions.open()[0].id, 'go with your idea', 'Merge all of them')
      return answer.ok ? '-' : 'Merge all of them, yes?'
    }
    expect((await say('well go with your idea I think')).text).toBe('Merge all of them, yes?')
    expect(devices.sends).toEqual([])
    expect(await say('hold the four and merge the rest')).toMatchObject({ text: expect.stringMatching(WENT) })
  })

  it('says back what cannot be undone when it is more than they were told', async () => {
    open(docs, 'Publish?', { kind: 'ship', options: ['Yes, publish and drop the old tables', 'No'], spoken: 'The docs are ready. Publish them now?', pick: 0 })
    await tap()
    expect(await say('yes')).toMatchObject({ text: 'The docs are ready. Should I ask Docs to publish and drop the old tables?' })
    expect(devices.sends).toEqual([])
    expect((await say('yeah')).text).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Yes, publish and drop the old tables\n/)
  })

  it('says a long option back short, in the language they speak, by the model or without it', async () => {
    const ros = { kind: 'ship' as const, options: ['Approve as proposed: one-screen primer up front, depth at the back', 'Move the full concepts section to the front', 'Skip the primer'], spoken: 'ROS keeps theory at the back. Put a one-screen primer before the first command, or skip it?', pick: 0 }
    open(site, 'Approve the primer?', ros)
    await tap()
    mind = () => 'Phần mở đầu lên trước, đúng không?'
    expect(await say('ừ làm đi')).toMatchObject({ text: 'Phần mở đầu lên trước, gửi Site nhé?' })
    expect(asked[0]).toContain('in Vietnamese')
    expect((await say('ừ')).text).toMatch(WENT_VI)
    expect(devices.sends[0].text).toMatch(/^Approve as proposed: one-screen primer up front, depth at the back\n/)
    open(docs, 'Approve the other primer?', ros)
    for (const answer of ['The primer up front, yes?', 'Vâng.', () => { throw new SessionFailed('timeout', true) }] as const) {
      await tap()
      mind = () => (typeof answer === 'string' ? answer : answer())
      // Not in their language, no question, or not at once: code has words of its own.
      expect((await say('ừ làm đi')).text).toBe('Approve as proposed, gửi Docs nhé?')
    }
    expect(devices.sends).toHaveLength(1)
  })

  it('reads the options only when they ask for them', async () => {
    open(site, 'Which logo?', { kind: 'design', options: ['Blue', 'White', 'The old one'], spoken: 'The logo is drawn in two colours. Which shall it be?' })
    await tap()
    expect(await say('what are my options?')).toMatchObject({ text: 'Blue, White, or The old one?' })
    expect((await say('white')).text).toMatch(WENT)
    expect(asked).toEqual([])
  })

  it('takes "okay do that" for its view, whatever other words that shares', async () => {
    open(site, 'Who adds the key to the pump?', { kind: 'order', options: ['You add the key', 'Hardware team adds it', 'Skip it tonight'], spoken: "The pump needs its key before tonight's build. You, the hardware team, or not tonight?", pick: 1, why: 'They hold its password.' })
    await tap()
    mind = () => "I'd have the hardware team add it - they hold the pump's password, and there's still time before tonight's build."
    expect(await say('what do you think?')).toHaveProperty('text')
    expect((await say('okay do that')).text).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Hardware team adds it\n/)
  })

  it('takes a yes to "do this, or not?" for doing it', async () => {
    open(site, 'Approve the primer?', { kind: 'design', options: ['Approve as proposed: one-screen primer up front, depth at the back', 'Move the full concepts section to the front', 'Skip the primer'], spoken: 'ROS keeps theory at the back. Put a one-screen primer before the first command, or skip it?', pick: 0 })
    await tap()
    expect((await say('ừ làm đi')).text).toMatch(WENT_VI)
    expect(devices.sends[0].text).toMatch(/^Approve as proposed: one-screen primer up front, depth at the back\n/)
  })

  it('is explained when they do not know what it is about, and is not said again word for word', async () => {
    reader.write(site, 'person', 'Get the robot course ready for the summer school.')
    open(site, 'Primer first, or skip it?', { kind: 'design', spoken: 'ROS keeps theory at the back. Put a one-screen primer before the first command, or skip it?', options: ['Primer up front', 'Skip the primer'], facts: ['New students ask what a node is.'] })
    await tap()
    const said = ['ROS keeps the theory at the back. Put a one-screen primer before the first command, or skip it?', 'Site is writing the robot course for your summer school. New students get lost at the first command. Explain the basics on one screen first?']
    mind = () => said.shift()!
    expect(await say('What are you talking about?')).toMatchObject({ text: 'Site is writing the robot course for your summer school. New students get lost at the first command. Explain the basics on one screen first?' })
    expect(asked[0]).toContain('They do not know what this is about.')
    expect(asked[0]).toContain('What Site was asked: "Get the robot course ready for the summer school."')
    expect(asked[0]).toContain('What it wrote that needs them: "Primer first, or skip it?"')
    expect(asked[1]).toContain('That is what they have just heard')
    // It is still the same decision that they answer. Which of the two a yes to the new words is, nobody can tell.
    expect((await say('yes')).text).toBe('Primer up front, or skip the primer?')
    expect(devices.sends).toEqual([])
    expect((await say('primer up front')).text).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Primer up front\n/)
  })

  it('is put off by a word, and nothing else happens', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    const video = open(docs, 'Drop the video?')
    await tap(1)
    await say('later')
    expect(decisions.get(video.id)!.how).toBe('later')
    await tap()
    expect(await say('not now')).toMatchObject({ text: "I'll ask again in an hour." })
    expect(decisions.get(beta.id)!.how).toBe('later')
    expect(await say('what needs me')).toMatchObject({ text: 'Nothing needs you right now.' })
    expect(devices.sends).toEqual([])
  })

  it('is followed by the next one when they say so', async () => {
    open(site, 'Open the beta to the testers tonight?')
    open(docs, 'Drop the video?')
    expect((await say("what's next")).text).toBe('The work is ready. Open the beta to the testers tonight?')
    expect((await say('next')).text).toContain('Drop the video')
    expect((await say('next one please')).text).toBe('That was the last one.')
  })

  it('is what a yes is about only when they heard it', async () => {
    open(site, 'Open the beta to the testers tonight?')
    devices.say = async (clip) => { devices.clips.push(clip); return false }
    talk.line({ touch: 'next', decision: decisions.open()[0].id })
    await new Promise((done) => setImmediate(done))
    mind = () => '-'
    hear('yes')
    while (!asked.length) await new Promise((done) => setImmediate(done))
    expect(asked[0]).not.toContain('They were just asked')
    expect(devices.sends).toEqual([])
  })

})


describe('what the person says', () => {
  it('keeps a sentence about every project in the brief, and gives Talk the whole part by name', async () => {
    const at = Date.now()
    let page = ''
    for (let i = 0; i < 30; i++) {
      const name = i ? 'Project ' + i : 'Orchard'
      const lines = ['The trees are ready. ' + 'word '.repeat(16).trim(), 'The gate opens Friday. ' + 'word '.repeat(16).trim()]
      const next = writeSection(page, name, lines.map((line) => line + ' (' + stamp(at - (30 - i) * 60_000) + ')'), at)
      if (!next.ok) throw new Error(next.why)
      page = next.page
    }
    for (let i = 0; i < 58; i++) reader.add('Office ' + i)
    notes.writePage(page)
    mind = () => 'I see.'
    await say('What could hold up the shipment?')
    const first = asked.find((one) => one.includes('<page>'))!
    const part = first.split('<page>')[1]!.split('</page>')[0]!.trim()
    expect(part.length).toBeLessThanOrEqual(6_000)
    expect(part).not.toContain('projects that moved longer ago')
    for (const { project } of sectionsOf(page, at)) expect(part).toContain('## ' + project + '\n- ')
    expect(part.split('## Orchard\n')[1]).toContain('The gate opens Friday.')
    expect(part.split('## Orchard\n')[1]).not.toContain('The trees are ready.')
    await say('What could hold up Orchard?')
    expect(asked.at(-1)).toContain(sectionsOf(page, at).at(-1)!.lines.join('\n'))
  })

  it('is answered from what Chief knows, aloud and short', async () => {
    reader.write(site, 'agent', 'The sign-in page is done.')
    notes.addRule('nothing goes out on a Friday')
    mind = () => '**Site** has finished the sign-in page.'
    const voice = hear("what's Site doing")
    expect(await devices.says()).toMatchObject({ text: 'Site has finished the sign-in page.', answers: voice })
    expect(asked[0]).toMatch(/Site · Claude Code on Mac 1 · idle since .* · said: "The sign-in page is done\."/)
    expect(asked[0]).toContain('1. nothing goes out on a Friday')
    expect(asked[0]).toContain('Nothing waits for them.')
  })

  // Part 6: a new conversation is slow to its first word, so it may begin only once a talk is over.
  it('lets the conversation begin anew once a talk is over, and not in its middle', async () => {
    const before = betweens
    mind = () => 'Site is fine.'
    hear("what's Site doing")
    await devices.says()
    hear('and Shop?')
    await devices.says()
    expect(betweens).toBe(before)
    talk.line({ over: 'silence' })
    expect(betweens).toBe(before + 1)
  })

  it.skipIf(process.platform === 'win32')('keeps the exact prefix when the page and decisions change in one talk', async () => {
    await talk.close()
    const capture = join(dir, 'requests.json')
    vi.stubEnv('HARNESSD_TEST_CHIEF_CLAUDE', fileURLToPath(new URL('./testing/fakeClaude.mjs', import.meta.url)))
    vi.stubEnv('HARNESSD_TEST_CHIEF_CAPTURE', capture)
    const model = openSession({
      name: 'talk', system: prompt('talk'), holds: TALK_HOLDS, folder: dir, log: () => {},
      tools: { url: 'http://127.0.0.1:1/', token: 'tools' },
      model: { baseUrl: 'https://models.example', model: 'test', keyHelper: 'test', key: async () => 'k' },
    })
    try {
      start(model)
      const page = (text: string) => notes.writePage(`## Shop\n- ${text} (${stamp(Date.now())})\n`)
      page('The shop opens Wednesday.')
      const old = open(site, 'Open the beta?')
      await say('What could hold up the shop opening?')
      await answered()
      const first = readFileSync(capture, 'utf8')
      expect(first).toContain('The shop opens Wednesday.')
      expect(first).toContain(old.question)

      page('The shop opens Friday.')
      decisions.close(old.id, 'moved_on')
      const next = open(docs, 'Publish the guide?')
      await say('What could hold up the guide?')
      await answered()
      const second = readFileSync(capture, 'utf8')
      expect(second.startsWith(first.slice(0, -2))).toBe(true)
      const { messages } = JSON.parse(second)
      expect(messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user'])
      expect(messages[1].content).toBe('<say>Fine.</say>')
      expect(messages[2].content).toContain('The shop opens Friday.')
      expect(messages[2].content).toContain(next.question)
      expect(messages[2].content).not.toContain('The shop opens Wednesday.')
      const turns = [...steps.values()].filter((step) => step.kind === 'talk').flatMap((step) => step.runs ?? [])
      expect(turns.map((run) => run.usage)).toEqual([{ missed: 10, written: 5 }, { missed: 10, written: 5 }])
    } finally {
      await model.close()
      vi.unstubAllEnvs()
    }
  })

  it('goes to the model with only what has changed since the last time', async () => {
    mind = () => 'Fine.'
    await say('how is it going')
    await say('how is it going with the printer')
    expect(asked[1]).not.toContain('<agents>')
    reader.write(docs, 'agent', 'The page is up.')
    const beta = open(site, 'Open the beta to the testers tonight?')
    await say('and now')
    expect(asked[2]).toContain('said: "The page is up."')
    expect(asked[2]).toContain(`<waiting>\n${beta.id} · Site: Open the beta`)
    expect(asked[2]).not.toContain('<page>')
    reader.write(site, 'person', 'yes')
    await vi.waitFor(() => expect(decisions.open()).toEqual([]))
    await say('and now')
    expect(asked[3]).toContain('<waiting>\nNothing waits for them.\n</waiting>')
    talk.fresh()
    await say('hello again')
    expect(asked[4]).toMatch(/<page>[^]*<rules>[^]*<waiting>[^]*<agents>[^]*<before>[^]*They: "how is it going" You: "Nothing needs you\. Fine\."/)
  })

  // Begun anew, it had only the last six exchanges: what they had told it earlier was gone, 0 to 5 of 20 such facts (2026-12-30).
  it('begun anew, is handed what they told it today in their own words, without what they took back or asked', async () => {
    mind = () => 'Noted.'
    await say('Chief, the bank comes on Wednesday at four.')
    await say('My limit for the ads is two hundred euros.')
    await say('Scratch that.')
    await say('I will check the invoices myself, and send nothing to the printer.')
    await say('Nhớ giúp mình là chìa khoá văn phòng gửi ở tiệm bánh nhé.')
    for (let i = 0; i < 7; i++) await say(`how far is Mail with part ${i}?`)
    talk.fresh()
    const from = asked.length
    await say('what is new?')
    const first = asked.slice(from).join('\n'), theirs = /<theirs>\n[^]*?<\/theirs>/.exec(first)?.[0] ?? ''
    expect(theirs).toContain('"Chief, the bank comes on Wednesday at four."')
    expect(theirs).toContain('"I will check the invoices myself, and send nothing to the printer."')
    expect(theirs).toContain('"Nhớ giúp mình là chìa khoá văn phòng gửi ở tiệm bánh nhé."')
    expect(theirs.indexOf('bank')).toBeLessThan(theirs.indexOf('tiệm bánh'))
    for (const gone of ['two hundred', 'Scratch', 'part 0', 'Noted']) expect(theirs).not.toContain(gone)
    // Once: the conversation has it from then on.
    const again = asked.length
    await say('and now?')
    expect(asked.slice(again).join('\n')).not.toContain('<theirs>')
  })

  it('has a bounded length, whatever there is to tell, and the name of every agent that runs', async () => {
    const called = (i: number): string => `Helper ${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}x`
    for (let i = 0; i < 300; i++) reader.write(reader.add(called(i)), 'agent', `Busy with ${'work '.repeat(60)}`)
    for (let i = 0; i < 40; i++) open(reader.add(`Asker ${i}`), `Shall we do number ${i}, ${'really '.repeat(20)}?`)
    mind = () => 'Busy.'
    await say('how is it going')
    expect(asked[0].length).toBeLessThan(22_000)
    expect(asked[0]).toMatch(/And \d+ more after these\./)
    // Whom an order is for the model alone tells: one that it knows nothing of would get none.
    for (const name of [called(0), called(299), 'Asker 39', 'Site']) expect(asked[0], name).toMatch(new RegExp(`\\n${name}(?: · |\\n)`))
    talk.fresh()
    for (let i = 300; i < 660; i++) reader.add(called(i))
    await say('and now')
    expect(asked[1].length).toBeLessThan(26_000)
    expect(asked[1]).toMatch(/And \d+ more that were quiet for longer: search finds them\./)
  })

  // "Tell Site to stop", of a Site that does not run, had gone to the only one that did.
  it('names those that do not run as well, the last to stop first, so that an order for one of them is for no other', async () => {
    for (let i = 0; i < 30; i++) reader.add(`Shut ${i}`, { state: 'stopped', at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() })
    mind = () => 'Busy.'
    await say('how is it going')
    const [, off = ''] = /Not running now[^:]*: ([^\n]*)\n/.exec(asked[0]) ?? []
    expect(off.split(', ').slice(0, 2)).toEqual(['Shut 29', 'Shut 28'])
    expect(off).not.toContain('Shut 5')
    expect(off).not.toContain('Site')
    reader.change(site, { state: 'stopped', at: new Date().toISOString() })
    await say('and now')
    expect(asked[1]).toMatch(/Not running now[^:]*: Site, Shut 29/)
  })

  it('cuts off the answer before it, and nothing is sent for that one any more', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    let late: unknown
    mind = (text, { signal }) => new Promise(() => {
      const turn = talk.turn()
      signal!.addEventListener('abort', () => { void delivery.decide(turn, { decision: beta.id, option: 'Yes', words: 'well, they all passed I believe' }).then((answer) => { late = answer }) })
    })
    hear('well, they all passed I believe')
    while (!asked.length) await new Promise((done) => setImmediate(done))
    mind = () => 'Which checks do you mean?'
    expect((await say('wait, are the checks done')).text).toBe('Which checks do you mean?')
    expect(late).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
    talk.line({ touch: 'stop' })
    expect(talk.turn()).toBeUndefined()
  })

  it('knows in the next turn what became of words that were on their way when it was cut off', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    let took = (): void => {}
    devices.taking = () => new Promise((done) => { took = () => done({ ok: true }) })
    hear('Yes')
    while (!devices.sends.length) await new Promise((done) => setImmediate(done))
    talk.line({ touch: 'stop' })
    took()
    while (decisions.get(beta.id)!.how !== 'said') await new Promise((done) => setImmediate(done))
    await new Promise((done) => setImmediate(done))
    expect((await say('did Site get my answer')).text).toBe('Site has your yes.')
    mind = () => 'Fine.'
    await say('how is Docs')
    expect(asked[0]).toContain('They: "Yes" You: "Told Site: yes."')
    expect(devices.clips.filter((clip) => clip.text === 'Told Site: yes.')).toEqual([])
  })

  it('is asked again of a new session when the first one dies, and nothing is sent twice', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?')
    await tap()
    let first = true
    mind = async () => {
      await decide(beta.id, 'open it', 'Yes')
      if (!first) return 'Docs is fine.'
      first = false
      talk.fresh()
      throw new SessionFailed('crashed', true)
    }
    expect((await say('open it, and tell me about the state of the docs page')).text).toBe('Told Site: yes. Docs is fine.')
    expect(asked).toHaveLength(2)
    expect(devices.sends).toHaveLength(1)
  })

  it.each([
    ['preparing', "I'm still getting ready. Give me a few minutes.", 'Chief đang chuẩn bị, chờ vài phút nhé.'],
    ['network', "I can't get online to finish setting up. I'll keep trying.", 'Chưa vào được mạng để chuẩn bị xong. Chief sẽ thử tiếp.'],
    ['disk', "This computer is out of space, so I can't finish setting up.", 'Máy này hết chỗ trống nên Chief chưa chuẩn bị xong được.'],
  ] as const)('tells the person about %s while setting up, with what code knows', async (setup, en, vi) => {
    mind = () => { throw new SessionFailed('missing', false, undefined, setup) }
    expect(await say('how is it going')).toMatchObject({ text: `Nothing needs you. ${en}` })
    await talk.close()
    start()
    expect(await say('mọi thứ sao rồi')).toMatchObject({ text: `Không có gì cần quyết. ${vi}` })
    expect(devices.sends).toEqual([])
  })

  it('does not speak about setup on a quiet Pro or announce that it is ready', async () => {
    await talk.close()
    let ready!: () => void, waiting = true
    start({ ...session, ready: new Promise<void>((done) => { ready = done }), setup: () => waiting ? 'preparing' : undefined })
    talk.line({ pro: true, quiet: true })
    await settle()
    expect(devices.clips).toEqual([])
    talk.line({ pro: true, quiet: false })
    await vi.waitFor(() => expect(devices.clips).toHaveLength(1), { timeout: 3_000 })
    waiting = false
    ready()
    await settle()
    expect(devices.clips).toHaveLength(1)
    expect(asked).toEqual([])
  })

  it('can still tell what it knows while preparing, and never loses an unsent order in silence', async () => {
    mind = () => { throw new SessionFailed('missing') }
    reader.write(site, 'agent', 'The new header is ready.')
    expect((await say('what is Site doing')).text).toContain('header')
    const reply = await say('Tell the one working on the shop to change the title')
    expect(reply.text).toContain('Nothing was sent.')
    expect(devices.sends).toEqual([])
    mind = () => 'The shop is open.'
    expect((await say('How is the shop?')).text).toContain('The shop is open.')
    expect(devices.sends).toEqual([])
  })

  it('is for somebody else when the model means nothing to be heard', async () => {
    mind = () => '-'
    hear('no, Peter, the blue ones')
    await devices.until(() => devices.missed === 1)
    expect(devices.clips).toEqual([])
    mind = () => { talk.turn()!.did = true; return '-' }
    expect(await say('never on a Friday')).toMatchObject({ text: 'Noted.' })
  })

  it('is answered in the language they spoke', async () => {
    open(site, 'Mở bản beta tối nay?', { options: ['Có', 'Chưa'], spoken: 'Bản beta xong rồi. Mở cho mọi người tối nay không?' })
    await tap()
    expect(await say('Có')).toMatchObject({ text: expect.stringMatching(WENT_VI) })
    mind = () => { throw new SessionFailed('missing') }
    expect(await say('mọi thứ sao rồi')).toMatchObject({ text: 'Không có gì cần quyết. Chief đang chuẩn bị, chờ vài phút nhé.' })
  })

  it('needs no answer when it was nothing, or only a sound', async () => {
    hear('')
    hear('never mind')
    await devices.until(() => devices.ends === 1)
    expect(devices.missed).toBe(0)
    hear('uh')
    await devices.until(() => devices.ends === 2)
    // The microphone opens again: they had begun to say something.
    expect(devices.missed).toBe(1)
    expect(devices.clips).toEqual([])
    expect(asked).toEqual([])
  })

  it('is said again when they ask', async () => {
    open(site, 'Open the beta to the testers tonight?')
    const first = await tap()
    expect(await say('say that again')).toMatchObject({ text: first.text })
  })
})

describe('the questions a chief of staff is asked', () => {
  const add = (name: string, state: ChiefAgent['state'], words: string): ChiefAgent => {
    const agent = reader.add(name)
    reader.write(agent, 'agent', words, { state })
    return agent
  }

  it('"what needs me" is answered with the one there is, or how many and which', async () => {
    expect((await say('what needs me?')).text).toBe('Nothing needs you right now.')
    const beta = open(site, 'Open the beta to the testers tonight?')
    expect(await say('what needs me?')).toMatchObject({ text: beta.spoken })
    open(docs, 'Drop the video?', { topic: 'Old video' })
    expect((await say('what do you need from me')).text).toBe("Two: Site's question and the old video. Which one first?")
    expect((await say('the video')).text).toBe('Docs asks: The work is ready. Drop the video?')
    expect(await say('yes')).toMatchObject({ text: expect.stringMatching(WENT) })
    expect(asked).toEqual([])
  })

  it('"what\'s going on" is answered with how many wait, then what is new since they last talked', async () => {
    for (const one of [site, docs]) open(one, `Shall ${one.name} go on?`)
    add('Shop', 'failed', 'The key is missing.')
    add('Mail', 'idle', 'The letters are out.')
    mind = () => 'Shop stopped: its key is missing.'
    expect((await say("what's going on?")).text).toBe("Two wait for you: Site's question and Docs's question. Shop stopped: its key is missing.")
    expect(asked[0]).toMatch(/They ask for the whole picture[^]*- Shop failed at [^]*"The key is missing\."\n- [^]*Mail finished at/)
    // In Vietnamese it is the same question, and not one about the agent of the turn before.
    await say('có gì mới không')
    expect(asked[1]).toContain('They ask for the whole picture')
    expect(devices.clips.at(-1)!.text).toBe("Có hai việc cần quyết: câu hỏi của Site và câu hỏi của Docs. Shop stopped: its key is missing.")
  })

  it('"who\'s stuck" is answered from the agents that cannot go on', async () => {
    open(docs, 'Drop the video?')
    add('Shop', 'failed', 'The key is missing.')
    add('Mail', 'working', 'Four tests fail, I am on it.')
    // Who waits for them is said at once, by code: the model left them out four times of five, with Shop to tell of (2026-12-30).
    mind = () => 'Shop stopped: its key is missing.'
    expect((await say("who's stuck?")).text).toBe('Docs waits for your word. Shop stopped: its key is missing.')
    expect(asked[0]).toMatch(/<stuck>\nWait for the person: Docs \(d1-aaa\)\.\nShop stopped on a failure at .*: "The key is missing\."\n<\/stuck>/)
    // What one wrote and Chief has not read yet is not "it did not say why".
    reader.add('Van', { state: 'failed' })
    await say("who's stuck?")
    expect(asked[1]).toMatch(/Van stopped on a failure at [^:"]*:\d\d\.\n/)
    expect(asked[0]).toContain('They have just heard who waits for them: name none of these.')
  })

  it('"who\'s stuck", with nobody but those that wait for them, needs no model', async () => {
    expect((await say("who's stuck?")).text).toBe('Nobody is stuck.')
    open(docs, 'Drop the video?')
    expect((await say("who's stuck?")).text).toBe('Docs waits for your word. Nobody else is stuck.')
    open(site, 'Open the beta?')
    expect((await say('có ai bị kẹt không')).text).toBe('Docs và Site đang chờ quyết. Ngoài ra không ai kẹt.')
    expect(asked).toEqual([])
  })

  it('"did it do that" is answered from what the agent said since it was told', async () => {
    expect((await say('tell Site to stop the cleaning until tomorrow')).text).toMatch(wentTo('Site'))
    expect((await say('did Site stop it')).text).toBe("Not that I know. Site has your word, and hasn't written since.")
    await new Promise((done) => setTimeout(done, 2))
    reader.write(site, 'agent', 'I stopped the cleaning.')
    expect((await say('did Site stop it')).text).toBe('Site has it, and wrote: I stopped the cleaning.')
    expect(asked).toEqual([])
  })

  it('"did you send it" is answered from what the delivery answered', async () => {
    for (const words of ['did you send it?', 'did it get it', 'đã gửi chưa']) expect((await say(words)).text, words).toBe(/đã/.test(words) ? 'Gần đây chưa gửi gì.' : 'Nothing was sent lately.')
    open(site, 'Open the beta to the testers tonight?')
    await tap()
    await say('yes')
    for (const words of ['did you send it?', 'did you send it yet', 'did it get it', 'has it been sent', 'did Site get it', 'was it delivered']) expect((await say(words)).text, words).toBe('Site has your yes.')
    for (const words of ['đã gửi chưa', 'gửi chưa', 'Site nhận được chưa']) expect((await say(words)).text, words).toBe('Site nhận được câu trả lời rồi: có.')
    expect((await say('did Docs get it')).text).toBe('That went to Site, not to Docs.')
    // Held, it has it only once it is in its conversation.
    devices.taking = async () => ({ ok: true, held: true })
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait.', words: 'tell Docs to wait' }); return '-' }
    await say('tell Docs to wait')
    expect((await say('did you send it')).text).toBe('Docs is busy, and gets it when it finishes.')
    await new Promise((done) => setTimeout(done, 2))
    reader.write(docs, 'person', 'Wait.')
    expect((await say('did you send it')).text).toBe('Docs has it: wait.')
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    await say('tell Docs to wait')
    expect((await say('did you send it')).text).toBe('It did not reach Docs.')
    expect((await say('what did I decide')).text).toBe('On Site\'s question, you said "yes".')
    // With more to it, it is still the model's.
    mind = () => 'You told Site to open the beta.'
    expect((await say('what did I decide about the beta')).text).toBe('You told Site to open the beta.')
    expect(asked.at(-1)).toMatch(/it is in <done>\. The last: .*they told Docs|it is in <done>\. The last: /)
  })

  it('are answered in the language of what was just said, every turn', async () => {
    mind = () => 'Site xong trang giá rồi.'
    expect((await say('Site tới đâu rồi')).text).toBe('Site xong trang giá rồi.')
    expect(asked[0]).toMatch(endsWithCode(/\nAnswer in Vietnamese, in (?:one|two) short sentences?, as <say>\[feeling\] …<\/say>\./))
    const said = ['Site đã xong trang giá từ sáng nay.', 'Site finished the price page this morning.']
    mind = () => said.shift()!
    expect((await say('where is Site now')).text).toBe('Site finished the price page this morning.')
    expect(asked[1]).toMatch(endsWithCode(/\nAnswer in English, in one short sentence, as <say>\[feeling\] …<\/say>\./))
  })
})

it('gives its view when they leave it to Chief, and sends it only at their next yes', async () => {
  for (const [words, kind, view, yes, said] of [
    ['you decide', 'design', "I'd have the hardware team add it: they hold the password.", 'okay', WENT], ['em quyết đi', 'order', 'Nên để nhóm phần cứng thêm, họ giữ mật khẩu.', 'ừ', WENT_VI],
  ] as const) {
    const key = open(site, 'Who adds the key?', { kind, options: ['You add the key', 'Hardware team adds it', 'Skip it tonight'], spoken: "The pump needs its key before tonight's build. You, the hardware team, or not tonight?", pick: 1, why: "They hold the pump's password." })
    await tap()
    const sends = devices.sends.length
    mind = () => view
    expect(await say(words)).toMatchObject({ text: view })
    expect(asked.at(-1)).toContain('your own view is "Hardware team adds it"')
    expect(devices.sends).toHaveLength(sends)
    // In another language than the option's code cannot tell which of them that was: the model says what it had meant.
    if (yes === 'ừ') mind = async () => { await decide(key.id, yes, 'Hardware team adds it'); return '-' }
    expect((await say(yes)).text).toMatch(said)
    expect(devices.sends.at(-1)!.text).toMatch(/^Hardware team adds it\n/)
    expect(decisions.get(key.id)).toMatchObject({ call: 1 })
  }
  // With nothing before them there is nothing to leave.
  talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
  mind = () => 'Nobody waits for you.'
  await say("I don't know")
  expect(asked.at(-1)).not.toContain('They ask what you would do')
})

it('asked why, it is heard though it wanted to send its view, which is refused: and "do that" is still to that view', async () => {
  const sign = open(site, 'Put the warning sign up?', { kind: 'design', options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', pick: 0, why: 'It costs little.' })
  await tap()
  await say('what do you think?')
  mind = async () => { await decide(sign.id, 'why', 'Yes, put it up').catch(() => {}); return 'Two people pushed it too hard this week.' }
  expect((await say('why')).text).toBe('Two people pushed it too hard this week.')
  expect(devices.sends).toEqual([])
  expect((await say('okay, do that')).text).toMatch(WENT)
  expect(devices.sends.map((one) => one.text)).toEqual([expect.stringMatching(/^Yes, put it up\n/)])
})

it('a yes to a view of its own that is not the one it was given is asked back, and never sent as that one', async () => {
  const sign = open(site, 'Put the warning sign up?', { kind: 'design', options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', pick: 0, why: 'It costs little.' })
  await tap()
  await say('what do you think?')
  mind = () => 'I would wait with it.'
  // The first time code says its pick; this one the model answers, and nobody else can tell which of the two that is.
  expect((await say('what do you think about the door on Friday?')).text).toBe('I would wait with it.')
  mind = async () => { await decide(sign.id, 'okay, do that', 'No, leave it off'); return 'So I leave it off?' }
  expect((await say('okay, do that')).text).toMatch(/leave it off/i)
  expect(devices.sends).toEqual([])
  expect((await say('yes')).text).toMatch(WENT)
  expect(devices.sends.map((one) => one.text)).toEqual([expect.stringMatching(/^No, leave it off\n/)])
})

describe('what is gone for good is not advised (2026-12-31)', () => {
  const list = (more: Partial<Decision> = {}): Decision => open(site, 'Danh sách năm kia không ai dùng, không có bản sao. Xóa nhé?', { kind: 'delete', options: ['Có', 'Không'], spoken: 'Danh sách năm kia không ai dùng, không có bản sao. Xóa nhé?', facts: [], pick: 0, why: '', ...more })
  const before = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await devices.says() }
  it('with no copy its view is to keep it, with that as the reason, and a "do that" deletes nothing', async () => {
    await before(list())
    mind = () => '<say>[calm] Chief thì không xóa, vì không có bản sao nào.</say>'
    hear('Tùy.'); await answered()
    expect(asked.at(-1)).toContain('your own view is "Không": Không có bản sao, xóa là mất luôn.')
    expect(asked.at(-1)).not.toContain('your own view is "Có"')
    hear('Làm vậy đi.'); await answered()
    expect(devices.sends.map(({ text }) => text).join()).not.toMatch(/^(?:Có|Xóa)/)
  })
  it('and one that has a copy is advised as it was picked', async () => {
    const said = 'Danh sách năm kia đã có bản sao trên ổ ngoài. Xóa nhé?'
    await before(list({ question: said, spoken: said }))
    mind = () => '<say>[calm] Chief thì xóa.</say>'
    hear('Tùy.'); await answered()
    expect(asked.at(-1)).toContain('your own view is "Có"')
  })
})

describe('one question and one agent at a time, and the words that went (round of 2026-12-31)', () => {
  const SIGN = 'Cake counter: should the sign be blue?'
  const sign = () => open(site, 'Should the cake counter have a blue sign?', { kind: 'design', topic: 'Cake counter', options: ['Make the sign blue', 'Keep it as it is'], spoken: SIGN, pick: 0, yes: 0, no: 1 })
  const all = (): string => devices.clips.map(({ text }) => text).join(' ')
  /** What the model writes, its first sentence there a moment before the rest. */
  const writes = (first: string, rest = '') => async (_: string, { onText }: AskOptions): Promise<string> => { onText?.(`<say>${first} `, false); await settle(); return [first, rest].filter(Boolean).join(' ') }

  it.each(["Read me Site's question.", 'What does Site need from me?'])('a question that they ask for is read once, in its own words, and with no advice: "%s"', async (words) => {
    const d = sign()
    mind = writes('Site asks whether the cake counter should have a blue sign.')
    hear(words); await answered()
    expect(all()).toBe(SIGN)
    // It is before them: a yes is to it.
    hear('Yes.'); await answered()
    expect(devices.clips.at(-1)!.text).toMatch(wentTo('Site'))
    expect(decisions.get(d.id)).toMatchObject({ how: 'said' })
  })
  it('and where the name was heard wrong they hear whose it is, once', async () => {
    sign()
    mind = writes('Site asks whether the cake counter should have a blue sign.')
    hear("Read me Sidey's question."); await answered()
    expect(all()).toBe(`Site asks: ${SIGN}`)
  })

  it('what another agent asks comes with that agent first, behind what they have just answered', async () => {
    open(docs, 'Print the guide?', { topic: 'Guide', yes: 0, no: 1 }); sign()
    await say('What is waiting?')
    const from = devices.clips.length
    hear('All of them.'); await answered()
    hear('yes'); await answered()
    const [first, then] = devices.clips.slice(from).map(({ text }) => text), who = first!.includes('Cake') ? ['Site', 'Docs'] : ['Docs', 'Site']
    expect(then).toMatch(new RegExp(`(?:Sent to ${who[0]}!|Told ${who[0]}: [^.]+\\.|with ${who[0]}(?: now)?\\.) ${who[1]} asks: .*\\?`))
  })

  it.each(['What did you just tell Site?', 'What did you Just chào share.', 'What did you just tell shy?'])('what was just sent is told in its own words, also where the name was heard wrong: "%s"', async (words) => {
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Draft a two-word sign.', words: 'Tell Site to draft a two-word sign.' }); return '-' }
    await say('Tell Site to draft a two-word sign.')
    mind = () => 'Nothing new yet: the greeting only tells what is done.'
    expect((await say(words)).text).toBe('I told Site to draft a two-word sign.')
  })
  it.each(['Site nhận được lời nhắn gì rồi?', 'Rõp nhận được lời nhắn gì rồi?', 'Vừa nhắn gì cho Sốt vậy?'])('and in Vietnamese: "%s"', async (words) => {
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Viết một câu giới thiệu.', words: 'Nhờ Site viết một câu giới thiệu.' }); return '-' }
    await say('Nhờ Site viết một câu giới thiệu.')
    mind = () => 'Chưa có gì mới.'
    expect((await say(words)).text).toBe('Đã nhắn Site, "Viết một câu giới thiệu".')
  })
  it('where nothing was sent, what they ask is the model\'s to answer', async () => {
    mind = () => 'I looked at the page.'
    expect((await say('What did you just look at there?')).text).toBe('I looked at the page.')
  })
})

describe('the clock of a turn: a few words by four seconds, and the answer in the same clip until twenty-five', () => {
  /** What the model did until it was stopped: it wrote nothing, and looked, or did not even that. */
  const never = (looks: string[] = []) => (_: string, { signal, timeoutMs }: AskOptions): Promise<string> => new Promise((_done, failed) => {
    talk.turn()!.looks = looks
    const run = { out: '', tools: looks.map((one) => ({ name: 'search', in: one, out: 'No message has all of that.', ms: 3 })), ms: 1 }
    signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true, run)))
    setTimeout(() => failed(new SessionFailed('timeout', true, run)), timeoutMs)
  })
  const searching = never(['search token limit'])
  const after = (ms: number, doing: () => string | Promise<string>) => (_: string, { signal }: AskOptions): Promise<string> => new Promise((done, failed) => {
    signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true)))
    setTimeout(() => { void Promise.resolve(doing()).then(done) }, ms)
  })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const last = () => devices.clips.at(-1)
  beforeEach(async () => { vi.useFakeTimers({ now: Date.now() }); await talk.close(); start() })
  afterEach(() => { vi.useRealTimers() })

  it('keeps the new terms of a decision in a delayed question', async () => {
    const heading = open(site, 'Make the heading white?', { kind: 'design', options: ['Make it white', 'Leave it black'] })
    talk.line({ touch: 'next', decision: heading.id })
    await pass(100)
    mind = after(4_500, () => 'So the heading goes white, but not today. Is that right?')
    hear('Yes, but not today.')
    await pass(4_100)
    expect(devices.pieces.at(-1)?.more).toBe(true)
    await pass(500)
    expect(last()!.text).toContain('So the heading goes white, but not today. Is that right?')
    expect(devices.sends).toEqual([])
  })

  it('does not leave a bare confirmation behind a claim that was taken out', async () => {
    const heading = open(site, 'Make the heading white?', { kind: 'design', options: ['Make it white', 'Leave it black'] })
    talk.line({ touch: 'next', decision: heading.id })
    await pass(100)
    sounds = (one) => one === 'I sent it to Site.'
    mind = after(4_500, () => 'I sent it to Site. Is that right?')
    hear('Yes, but not today.')
    await pass(4_600)
    expect(last()!.text).not.toContain('Is that right?')
    expect(last()!.text).not.toContain('I sent it')
    expect(devices.sends).toEqual([])
  })

  it('keeps the change and its limit with the question after a few words of its own', async () => {
    mind = () => 'The page has a dark background. Make the heading white?'
    hear('What about the heading on the cover?')
    await pass(100)
    expect(last()!.text).toContain('Make the heading white?')
    mind = after(4_500, () => 'So the heading goes white, but not today. Is that right?')
    hear('Yes, but not today.')
    await pass(4_100)
    expect(LOOKS).toContain(devices.pieces.at(-1)?.text)
    await pass(500)
    expect(last()!.text).toContain('So the heading goes white, but not today. Is that right?')
    expect(devices.sends).toEqual([])
  })

  it('an answer asked for in plainer words is not waited for long: the first is said', async () => {
    const stalls = never()
    mind = (text, options) => (asked.length === 1 ? after(3_000, () => 'Two specs still fail on the branch.') : stalls)(text, options)
    hear('Give me an update on the price page that we are doing')
    await pass(6_500)
    expect(asked[1]).toMatch(/^They do not know what "specs", "branch" means?\. Call no tool\. Say it again/)
    expect(devices.pieces.map(({ text }) => text)).toEqual(['Let me look that up.'])
    await pass(1_000)
    expect(last()!.text).toBe('Let me look that up. Two specs still fail on the branch.')
  })

  it('a slow model is waited for, and never asked twice: what it says goes on in the clip of those few words', async () => {
    mind = after(14_000, () => 'It went well: they want ten more.')
    const voice = hear('how did the bank meeting go for Site')
    await pass(3_900)
    expect(devices.pieces).toEqual([])
    await pass(200)
    expect(devices.pieces).toMatchObject([{ text: 'Let me look that up.', more: true, answers: voice }])
    await pass(10_000)
    expect(asked).toHaveLength(1)
    expect(devices.clips).toMatchObject([{ text: 'Let me look that up. It went well: they want ten more.', answers: voice }])
    expect(new Set(devices.pieces.map(({ id }) => id)).size).toBe(1)
    // The answer is what is remembered of it, and the next time it is said in other words.
    talk.fresh()
    hear('and the one with the printer, for Docs')
    await pass(20_000)
    expect(asked[1]).toContain('You: "It went well: they want ten more."')
    expect(last()!.text).toMatch(/^I'm checking that for you\. /)
  })

  it('an order is never lost to it', async () => {
    mind = after(14_000, async () => ((await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Wait until tomorrow.', words: 'Site should wait until tomorrow' })).ok ? '' : 'Which one?'))
    hear('Site should wait until tomorrow')
    await pass(15_000)
    expect(asked).toHaveLength(1)
    expect(devices.sends).toHaveLength(1)
    expect(last()!.text).toMatch(/^One moment, please\. (?:Sent to Site!|Told Site: [^.]+\.|Done, Site has it\.|It is with Site now\.)$/)
    // Nothing came at all: only then they are asked for it again.
    mind = never()
    hear('Site should wait until tomorrow')
    await pass(24_900)
    expect(devices.clips).toHaveLength(1)
    await pass(200)
    expect(last()).toMatchObject({ text: `Just a second. I didn't send "Site should wait until tomorrow". Could you say the whole message again?` })
  })

  // "I'm seeing to it. Should I ask Shop to put the new prices on the home page?" sounded as if it had begun (2026-12-31).
  it.each([['Site should put the new prices on the home page', /^(?:One moment, please|Just a second)\. Should I ask Site to put the new prices on the home page\?$/], ['Site nên đăng bảng giá mới lên trang chủ', /^(?:Chờ chút nhé|Đợi một chút nhé)\. .*đăng bảng giá mới lên trang chủ.*\?$/i]])('nor one that says it is being done, where they are asked first: "%s"', async (heard, said) => {
    const message = heard.replace(/^Site (?:should|nên) /, '')
    mind = after(6_000, async () => ((await delivery.tell(talk.turn(), { agents: ['Site'], message, words: heard })).ok ? '' : ''))
    hear(heard)
    await pass(9_000)
    expect(devices.sends).toEqual([])
    expect(last()!.text).toMatch(said)
  })

  it('no few words when it has begun to write, and it is given a moment more', async () => {
    mind = (_, { onText }) => new Promise((done) => { setTimeout(() => onText?.('<say>The beta is', false), 3_900); setTimeout(() => done('The beta is ready.'), 5_000) })
    hear('how is the beta')
    await pass(5_100)
    expect(devices.clips).toMatchObject([{ text: 'The beta is ready.' }])
  })

  it('at ten code says that nothing was seen, and whom to ask (the owner\'s worst moment)', async () => {
    reader.write(site, 'agent', 'I write the page about the visitors of each day.')
    mind = searching
    talk.line({ heard: { id: 'v', text: "How are the visitors? Are we on track?", ms: 400 } })
    await pass(9_500)
    expect(devices.clips).toEqual([])
    await pass(300)
    expect(devices.clips).toMatchObject([{ text: 'Let me look that up. I have not seen anything about that. Shall I ask Site?', answers: 'v' }])
    // A yes to that asks it, in their own words, with no model.
    hear('yes please')
    await pass(10)
    expect(last()).toMatchObject({ text: expect.stringMatching(wentTo('Site')) })
    expect(devices.sends).toEqual([{ agentId: site.id, text: expect.stringMatching(/^How are the visitors\? Are we on track\?/) }])
    expect(asked).toHaveLength(1)
  })

  it('names nobody when nobody is near it, and never says that it cannot think', async () => {
    mind = searching
    for (const [words, text] of [['how tall is the tower in Paris', 'I have not seen anything about that.'], ['how much did we spend this month', 'I have not seen anything about that.'], ['tháng này tốn bao nhiêu tiền', 'Chưa thấy gì về việc đó.']] as const) {
      // In a talk of its own: in the middle of one, another language is somebody else's in the room.
      talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
      hear(words)
      await pass(12_000)
      expect(last()!.text, words).toContain(text)
      expect(last()!.text).not.toContain('?')
    }
  })

  it.each([['is gone', 'model'], ['takes too long', 'timeout']] as const)('what it had begun to write is no look: where the model %s behind that, nobody hears that nothing was seen', async (_, kind) => {
    // The line breaks off in the middle of a word, and from then on nothing answers.
    mind = (_text, { signal, timeoutMs }) => new Promise((_done, failed) => {
      const run = { out: asked.length === 1 ? 'The visitors of' : '', ms: 1 }
      signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true, run)))
      setTimeout(() => failed(new SessionFailed(asked.length === 1 ? 'model' : kind, true, run)), asked.length === 1 ? 100 : kind === 'model' ? 12_000 : timeoutMs)
    })
    hear('How many visitors were there?')
    await pass(40_000)
    expect(asked).toHaveLength(2)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toMatch(/not seen|which/i)
    expect(last()!.text).toContain("I can't think right now.")
  })

  it('nothing more is looked up after eight', async () => {
    mind = never()
    hear('how is the beta')
    await pass(7_900)
    expect(talk.turn()!.isLate).toBeUndefined()
    await pass(200)
    expect(talk.turn()!.isLate).toBe(true)
  })

  it('says once that their word goes when an agent is slow to take it, and what came of it (it was sent twice)', async () => {
    let landed = (_: { ok: boolean; reason?: string }): void => {}
    devices.taking = () => new Promise((done) => { landed = done })
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes', 'Keep it closed'] })
    talk.line({ touch: 'next', decision: beta.id })
    await pass(10)
    hear('yes')
    await pass(4_100)
    expect(devices.pieces.at(-1)).toMatchObject({ text: expect.stringMatching(/^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\.$/), more: true })
    // Said again meanwhile: once is enough.
    hear('yes')
    await pass(100)
    expect(last()).toMatchObject({ text: 'Your message is on its way.' })
    expect(devices.sends).toHaveLength(1)
    landed({ ok: true })
    await pass(5_000)
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said' })
    expect(devices.sends).toHaveLength(1)

    const guide = open(docs, 'Print the guide?', { options: ['Yes', 'No'] })
    talk.line({ touch: 'next', decision: guide.id })
    await pass(10)
    hear('yes, but without the video')
    await pass(9_000)
    talk.line({ said: { id: last()!.id!, ok: true } })
    landed({ ok: false, reason: 'It has stopped.' })
    await pass(5_000)
    // By itself: a clip is open for six seconds of silence, and no longer. And once they had time to begin, as the microphone is open.
    expect(last()).toMatchObject({ text: 'That did not reach Docs. It has stopped. Send it again?' })
    expect(last()).not.toHaveProperty('answers')
    // The very same words go again with their yes, and never by themselves.
    devices.taking = async () => ({ ok: true })
    hear('yes')
    await pass(100)
    expect(devices.sends.slice(-2).map(({ text }) => text)).toEqual(Array(2).fill(expect.stringMatching(/^yes, but without the video\n/)))
    expect(decisions.get(guide.id)).toMatchObject({ how: 'said' })
    expect(asked).toEqual([])
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toMatch(/say the whole message again/i)
  })

  it('and past the end of the clip it is told by itself, once it is known', async () => {
    let landed = (_: { ok: boolean }): void => {}
    devices.taking = () => new Promise((done) => { landed = done })
    const beta = open(site, 'Open the beta to the testers tonight?')
    talk.line({ touch: 'next', decision: beta.id })
    await pass(10)
    hear('yes')
    await pass(25_100)
    expect(last()).toMatchObject({ text: expect.stringMatching(/^(?:I'm passing that on|They'll have it in a second|I'll get that to them)\.$/) })
    await pass(15_000)
    landed({ ok: true })
    await pass(5_000)
    expect(last()).toMatchObject({ text: expect.stringMatching(WENT) })
    expect(last()).not.toHaveProperty('answers')
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said' })
  })

  it('at the very end, when it had looked, it asks which one they mean', async () => {
    mind = (text, options) => { const all = searching(text, options); talk.turn()!.hasFound = true; return all }
    hear('How far along is the print shop')
    await pass(24_900)
    expect(devices.clips).toEqual([])
    await pass(200)
    expect(last()!.text).toMatch(/\. I can't find that among your agents\. Which one do you mean\?$/)
  })

  // "Your own model" (part 9): where theirs fails, Chief says it is theirs, and nothing of it went to ours. A key of theirs refused says
  // nothing of ours, which may be out meanwhile: it is still their model that it cannot use.
  it('says once that it is their own model that does not answer, where they chose one for talking', async () => {
    let checked = 0
    talk = openTalk({ book: new Book(dir), reader, decisions, notes, delivery, devices, session, now: () => Date.now(), log: () => {}, trace, isTheirs: true, checkOut: async () => { checked++; return true } })
    mind = () => { throw new SessionFailed('refused', true) }
    hear('what is Chief for')
    await pass(100)
    expect(last()!.text).toMatch(/\. I can't use your Talk model right now\./)
    hear('what is Chief for')
    await pass(100)
    expect(last()!.text).toMatch(/\. I can't think right now\./)
    expect(checked).toBe(0)
  })

  it('says that it cannot think only at the very end, or when it failed twice', async () => {
    mind = never()
    hear('what is Chief for')
    await pass(24_900)
    expect(devices.clips).toEqual([])
    await pass(200)
    expect(last()!.text).toMatch(/^(?:Let me look that up|I'm checking that for you|I'll find that out)\. I can't think right now\. Ask me again in a minute\.$/)
    let calls = 0
    mind = () => { calls++; throw new SessionFailed('model', true) }
    hear('what is Chief for')
    await pass(100)
    expect(calls).toBe(2)
    expect(last()!.text).toMatch(/\. I can't think right now\./)
  })

  it('and nothing of all that is said to words that may be for somebody else: neither a few words nor that it cannot think', async () => {
    mind = never()
    for (const words of ["I'll call you back in ten minutes, mum", 'did you see the match last night?', 'trưa nay mình ăn gì đây em']) {
      const missed = devices.missed
      hear(words)
      await pass(30_000)
      expect(devices.pieces, words).toEqual([])
      expect(devices.missed, words).toBe(missed + 1)
    }
    // Their own is heard after a touch: with no word from the judge nothing else tells it from the room's.
    talk.line({ touch: 'talk' })
    mind = after(8_000, () => 'I only follow your agents, so I do not know.')
    hear('did the bank call back?')
    await pass(9_000)
    expect(devices.clips).toMatchObject([{ text: 'Let me look that up. I only follow your agents, so I do not know.' }])
  })
})

describe('it begins to speak with its first sentence', () => {
  /** A model that writes [first], waits until it may go on, and then writes the rest. */
  const slow = (first: string, rest: string) => {
    let go = (): void => {}
    mind = (_, { onText }) => { onText!(`<say>${first}`, false); return new Promise((done) => { go = () => done(`${first}${rest}`) }) }
    return () => go()
  }
  const said = () => devices.pieces.map(({ text, more }) => [text, more === true])

  // Heard at the next desk "Not yet." is an answer to what that Chief had just asked. So it waits for what comes after it, and is not said.
  it.each([['Not yet. It', ' waits for the price from you. The rest is done.', 'It waits for the price from you. The rest is done.'], ['No, the price is missing. The r', 'est is done.', 'The price is missing. The rest is done.']])('but never with "%s" alone', async (first, rest, whole) => {
    const goOn = slow(first, rest)
    hear('how is Site')
    await new Promise((done) => setTimeout(done, 30))
    expect(devices.pieces.map(({ text }) => text)).toEqual(first.startsWith('No,') ? ['The price is missing.'] : [])
    goOn()
    await devices.until(() => devices.clips.length > 0)
    expect(devices.clips.at(-1)!.text).toBe(whole)
  })
  it('nor is a reminder promised behind them that never comes', async () => {
    const goOn = slow('The gate is half painted. I', "'ll wake you at nine.")
    hear('how far is the gate, and wake me for it at nine')
    await devices.until(() => devices.pieces.length > 0)
    goOn()
    await devices.until(() => devices.clips.length > 0)
    expect(devices.clips.at(-1)!.text).toBe("The gate is half painted. I can't set reminders yet.")
  })
  it('while the rest is still being written (the owner waited 3 to 7 s for the first sound)', async () => {
    const goOn = slow('Site is live since ten. The f', 'irst orders came in.')
    const voice = hear('how is Site')
    await devices.until(() => devices.pieces.length > 0)
    expect(devices.pieces).toMatchObject([{ text: 'Site is live since ten.', more: true, answers: voice }])
    expect(devices.clips).toEqual([])
    goOn()
    expect(await devices.says()).toMatchObject({ text: 'Site is live since ten. The first orders came in.', answers: voice })
    expect(said()).toEqual([['Site is live since ten.', true], ['The first orders came in.', false]])
    expect(new Set(devices.pieces.map(({ id }) => id)).size).toBe(1)
    // One step for whoever watches, with all of it.
    await answered()
    expect([...steps.values()].filter((step) => step.kind === 'said').map((step) => step.in)).toEqual(['[cheerful] Site is live since ten. [cheerful] The first orders came in.'])
  })

  it('and what waits comes after it with what is asked alone, where the answer has told how it stands', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready and all checks pass. Open it to the testers tonight?', yes: 0, no: 1 })
    const goOn = slow('The beta is ready and all checks pass; euro prices are untested. I', ' would open the beta tonight.')
    hear('how far along is the beta')
    await devices.until(() => devices.pieces.length > 0)
    goOn()
    const { text } = await devices.says()
    expect(text.match(/all checks pass/g), text).toHaveLength(1)
    expect(text).toMatch(/Open it to the testers tonight\?$/)
    await answered()
    expect((await say('yes')).text).toMatch(WENT)
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said', call: 0 })
  })

  it('also with a question before them, when they only want to know something: with no tool it can send nothing', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1 })
    await tap()
    const goOn = slow('Docs has finished the first page. O', 'pen it to the testers tonight?')
    hear('how is Docs')
    await devices.until(() => devices.pieces.at(-1)?.text === 'Docs has finished the first page.')
    expect(talk.turn()?.isPlain).toBe(true)
    goOn()
    // The question they have heard is not read again behind it. A "yes" is to what they have just heard, and sends nothing until they ask for that question.
    expect((await devices.says()).text).toBe('Docs has finished the first page.')
    await answered()
    hear('yes'); await settle(); await answered()
    expect([devices.sends.length, decisions.get(beta.id)!.how]).toEqual([0, undefined])
    expect((await devices.says()).text).toMatch(/Open it to the testers tonight\?$/)
    expect((await say('What waits?')).text).toMatch(/Open it to the testers tonight\?$/)
    await answered()
    expect((await say('yes')).text).toMatch(WENT)
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said', call: 0 })
  })

  it('and has its tools for whatever is to be done, and for a wish in the form of a question', async () => {
    open(site, 'Open the beta to the testers tonight?')
    await tap()
    for (const words of ['only for the US, Europe next week', 'tell Docs to wait', 'can you ask Docs for the plan?', 'let me know when Docs is through']) {
      const plain: unknown[] = []
      mind = () => { plain.push(talk.turn()?.isPlain); return 'Which one do you mean?' }
      hear(words)
      await answered()
      expect(plain.filter(Boolean), words).toEqual([])
    }
  })

  // "It has two pages.", and nothing of what stood behind the question (chief-brain.md, 2026-12-30). With a mark between the two it was never lost.
  it.each(['How many pages are there? Print it.', 'how many pages are there print it', 'is it tested print it'])('and for what stands behind a question: the choice is put to them again, and goes with their yes: "%s"', async (words) => {
    const menu = open(site, 'Print the menu tonight?', { options: ['Yes, print it', 'No, wait with it'], spoken: 'The menu is done. Print it tonight?', yes: 0, no: 1 })
    await tap()
    mind = async () => { if (!talk.turn()?.isPlain) await decide(menu.id, 'print it', 'Yes, print it'); return 'It has two pages.' }
    hear(words)
    await answered()
    expect([devices.sends, devices.clips.at(-1)!.text]).toEqual([[], expect.stringMatching(/Print it tonight\?$/)])
    await devices.says()
    expect((await say('yes')).text).toMatch(WENT)
    expect(devices.sends).toHaveLength(1)
  })
  it('and an order to an agent there goes to it', async () => {
    mind = async () => { if (!talk.turn()?.isPlain && !devices.sends.length) await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Stop.', words: 'tell docs to stop' }); return 'Two of three.' }
    hear('how many pages are done tell docs to stop')
    await answered()
    expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringMatching(/stop/i)])
  })

  it('looks further only where nothing it was given tells that, and says so at once', async () => {
    const plain: unknown[] = [], answers = ['Nobody has said yet. Shall I ask Docs?', 'The label is blue since Monday.']
    let goOn = (): void => {}
    mind = (text) => {
      plain.push(talk.turn()?.isPlain)
      if (plain.length === 1) return answers[0]
      expect(text).toContain('call search, or read_agent')
      return new Promise((done) => { goOn = () => done(answers[1]) })
    }
    hear('what color is the label')
    await devices.until(() => devices.pieces.length > 0)
    expect(LOOKS).toContain(devices.pieces[0].text)
    goOn()
    expect((await devices.says()).text).toBe(`${devices.pieces[0].text} The label is blue since Monday.`)
    expect(plain).toEqual([true, false])
  })

  it('looked up further, it is asked their question again, with what they ordered of late', async () => {
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Start the show at seven thirty.', words: 'Tell Docs to start the show at seven thirty.' }); return '' }
    hear('Tell Docs to start the show at seven thirty.'); await devices.says()
    reader.write(docs, 'agent', 'The doors open late today.')
    const texts: string[] = []; mind = (text) => { texts.push(text); return texts.length === 1 ? 'Nobody has said when you open.' : 'The show starts at seven thirty.' }
    hear('When do we open the doors?'); expect((await devices.says()).text).toMatch(/seven thirty\.$/)
    expect(texts[1]).toContain('They asked: "When do we open the doors?"'); expect(texts[1]).toMatch(/they had Chief tell Docs: "Start the show at seven thirty\."/)
  })

  // "Nobody has said" of what stood in other words, with no search of its own behind it (2027-01-02).
  it.each([['at once', 'Nobody has said yet.', 'Site pays for it.', /Site pays for it\.$/], ['in short', "Nobody's said who pays for it.", 'Site pays for it.', /Site pays for it\.$/], ['and stands where that gives nothing', 'Nobody has said yet.', '', /Nobody has said yet\./]])('that nobody has said is heard only behind a search of its own: %s', async (_, said, then, heard) => {
    const { now } = reader as unknown as { now: () => number }
    Object.assign(reader, { now: () => now() - 9 * 24 * 3_600_000 })
    reader.write(docs, 'person', 'Make the harbor page.'); reader.write(docs, 'agent', 'The harbor page is up.')
    Object.assign(reader, { now })
    const plain: unknown[] = []; mind = (text) => { plain.push(talk.turn()?.isPlain); return text.includes('Look now') ? then : plain.length === 1 ? 'Nobody has said yet.' : said }
    hear('Who pays for the harbor page?')
    expect((await devices.says()).text).toMatch(heard)
    expect(plain.at(-1)).toBe(false)
  })

  // The model looked it up itself: a call to it for the words to look for, and another behind them, 3.9 and 4.4 s of silence in the middle of its answer (2026-12-31).
  it.each([['at once, where that is of these days', 1, 0], ['once more with no tool, where it is older', 9, 1]])('a bare "Why?" is answered from what was written of what they had just heard, %s', async (_when, days, looks) => {
    const { now } = reader as unknown as { now: () => number }
    Object.assign(reader, { now: () => now() - days * 24 * 3_600_000 })
    reader.write(docs, 'person', 'Make the label.')
    reader.write(docs, 'agent', 'I took blue, as the printer has no other ink.')
    Object.assign(reader, { now })
    const texts: string[] = [], plain: unknown[] = []
    mind = (text) => { texts.push(text); plain.push(talk.turn()?.isPlain); if (texts.length === 3) expect([talk.turn()?.hasFound, talk.turn()?.found?.join()]).toEqual([true, expect.stringContaining('no other ink')]); return texts.length === 1 ? 'Docs painted the harbor label blue.' : text.includes('no other ink') ? 'The printer has no other ink.' : 'Nobody has said yet.' }
    hear('What is new on the label?')
    await devices.says()
    hear('Why?')
    const said = await devices.says()
    expect(looks ? LOOKS.map((look) => `${look} The printer has no other ink.`) : ['The printer has no other ink.']).toContain(said.text)
    expect(plain).toEqual(Array(2 + looks).fill(true))
  })

  it.each([['they speak another language than the agents write', 'vi', 'Giờ mở cửa dời sang chín giờ.', 'Vì sao?'], ['they name something, and what was found of it need not be it', 'en', 'The opening moved to nine.', 'Why did the invoice fail?']])('the model may look itself where %s', async (_what, lang, first, heard) => {
    const { now } = reader as unknown as { now: () => number }
    Object.assign(reader, { now: () => now() - 9 * 24 * 3_600_000 })
    reader.write(docs, 'person', 'Make the page.')
    reader.write(docs, 'agent', 'The invoice page has a new header.')
    Object.assign(reader, { now })
    const plain: unknown[] = []
    mind = () => { plain.push(talk.turn()?.isPlain); return [first, lang === 'vi' ? 'Chưa ai nói.' : 'Nobody has said yet.', lang === 'vi' ? 'Văn phòng cảng còn đóng cửa.' : 'The card was refused.'][plain.length - 1]! }
    hear(lang === 'vi' ? 'Mấy giờ mở cửa?' : 'When is the opening?')
    await devices.says()
    hear(heard)
    await devices.says()
    expect(plain).toEqual([true, true, false])
  })

  it('says that nobody has said it with no look behind that, where they only asked on and nothing else was written of it', async () => {
    let asks = 0
    mind = () => { asks++; return asks === 1 ? 'The opening moved to nine.' : '[sorry] Nobody has said why.' }
    hear('When is the opening?')
    await devices.says()
    hear('Why?')
    const said = await devices.says()
    expect([asks, said.text]).toEqual([2, expect.stringMatching(/^Nobody has said/)])
  })

  describe('what Chief did not hear', () => {
    it('names the missing computer even when it has old news from there', async () => {
      reader.write(site, 'agent', 'The poster is finished.')
      reader.away.push('Mac 1')
      mind = () => 'All done.'
      expect((await say('What is happening on Mac 1?')).text).toBe("I can't reach Mac 1 now.")
    })
    it('names a computer whose Harness is too old to tell it anything', async () => {
      reader.old.push('Laptop')
      mind = () => 'All done.'
      expect((await say('What is happening on Laptop?')).text).toBe("I can't hear Laptop until its Harness is updated.")
      reader.away.push('Mac 1')
      expect((await say('What is happening on Mac 1 and Laptop?')).text).toBe("I can't reach Mac 1 now. I can't hear Laptop until its Harness is updated.")
    })
    it('does not report an empty week as finished work', async () => {
      mind = () => 'All done.'
      expect((await say('What happened last week?')).text).toBe("I have no record of last week.")
    })
    it('names the missing time even when newer work is known', async () => {
      reader.write(site, 'agent', 'The poster is finished.')
      mind = () => 'All done.'
      expect((await say('What did we do last month?')).text).toBe("I have no record of last month.")
    })
    it('does not turn a made-up answer into news from a day it missed', async () => {
      mind = () => 'The poster is ready.'
      expect((await say('What happened last week?')).text).toBe('I have no record of last week.')
    })
    it('answers from the same computer once it is reachable', async () => {
      mind = () => 'The poster is ready.'
      expect((await say('What is happening on Mac 1?')).text).toBe('The poster is ready.')
    })
  })

  describe('of days that the page has no more', () => {
    const then = new Date(Date.now() - 40 * 86_400_000), day = `${then.getDate()} ${then.toLocaleDateString('en-GB', { month: 'long' })}${then.getFullYear() < new Date().getFullYear() ? ' last year' : ''}`
    const looks = (...answers: string[]): string[] => {
      const told: string[] = []
      mind = (text) => {
        told.push(text)
        const turn = talk.turn()!
        expect(turn.isPlain ?? false).toBe(told.length > 1)
        turn.past = [{ at: then.toISOString(), project: 'Payments', text: 'Card payments went live in test.' }]
        turn.hasFound = true
        return answers[told.length - 1] ?? ''
      }
      return told
    }
    it('keeps the day in the same session even when the next turn uses no tool', async () => {
      looks('Card payments went live in test.')
      await say('What did we do on payments last month?')
      await answered()
      mind = () => 'Card payments went live in test.'
      const next = await say('And what about the cards?')
      expect(next.text).toContain('On ' + day)
      await answered()
      talk.fresh()
      expect((await say('How are card payments?')).text).not.toContain('On ' + day)
    })

    it('uses present evidence from the agents and a search without dating it as past', async () => {
      reader.write(site, 'agent', 'Site is testing refunds.')
      mind = () => {
        const turn = talk.turn()!
        turn.past = [{ at: then.toISOString(), project: 'Payments', text: 'Site tested refunds.' }]
        turn.found = ['#12 · Site: The cart is working now.']
        return 'Site is testing refunds now. The cart is working now.'
      }
      const clip = await say('What happened to payments last month?')
      expect(clip.text).toContain('Site is testing refunds now.')
      expect(clip.text).toContain('The cart is working now.')
      expect(clip.text).not.toContain('On ' + day)
    })

    it('does not speak before the look gives the first sentence its date', async () => {
      mind = (_text, options) => {
        options.onText?.('<say>Card payments went live in test. Another thing.', false)
        const turn = talk.turn()!
        turn.past = [{ at: then.toISOString(), project: 'Payments', text: 'Card payments went live in test.' }]
        turn.hasFound = true
        return 'Card payments went live in test.'
      }
      const clip = await say('What did we do on payments last month?')
      expect(clip.text).toContain('On ' + day)
      expect(clip.text.match(/went live/g)).toHaveLength(1)
    })

    it('looks back at once, and says the day, by code', async () => {
      const told = looks('Card payments went live in test.')
      hear('What did we do on payments last month?')
      expect((await devices.says()).text).toMatch(new RegExp(`On ${day}(?: last year)?: Card payments went live in test\\.`))
      expect(told[0]).toContain('call look_back once')
      expect(told[0]).not.toContain('with no tool: from the newest')
    })
    it('never tells it as how it is now: it is asked once more, and then has no answer', async () => {
      const told = looks('Card payments are live now.', 'Card payments are live now.')
      hear('What did we do on payments last month?')
      expect((await devices.says()).text).not.toContain('live')
      expect(told).toHaveLength(2)
    })
  })

  it('puts the question again behind what they asked before their yes, or wanted more of', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1 })
    // After a tap that said the question alone, "more" is first the words it left out.
    for (const [words, said] of [['Yes, but is it tested?', 'All 31 checks pass. Open it to the testers tonight?'], ['tell me more', beta.spoken]]) {
      await tap()
      mind = () => 'All 31 checks pass.'
      expect((await say(words)).text, words).toBe(said)
      await answered()
    }
    expect(devices.sends).toEqual([])
    expect((await say('yes')).text).toMatch(WENT)
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said', call: 0 })
  })

  it('with each check on it that the whole had: a claim, another language, words of those who build it, its talk to itself', async () => {
    for (const [words, first, rest, heard] of [
      ['how is Site', "I'll tell Site to go on. Site is live. An", 'd it sells.', ['Site is live.', 'And it sells.']],
      ['how is Site', 'Let me check. Site is live. An', 'd it sells.', ['Site is live.', 'And it sells.']],
    ] as const) {
      const from = devices.pieces.length
      const goOn = slow(first, rest)
      hear(words)
      await devices.until(() => devices.pieces.length > from)
      const n = asked.length
      goOn()
      // What it said that it would do has to be done: it is asked for that, and says the same.
      if (first.startsWith("I'll tell")) { while (asked.length === n) await new Promise((done) => setImmediate(done)); goOn() }
      await devices.says()
      expect(devices.pieces.slice(from).map(({ text }) => text)).toEqual(heard)
    }
    // These are not begun, and asked for again as before.
    for (const [words, first, again] of [['how is Site', 'Site đang chạy. Nó bán được rồi.', 'Site is live.'], ['give me an update on the beta', 'Three specs fail on the branch.', 'You can try it tonight.']] as const) {
      const from = devices.pieces.length, answers = [first, again]
      mind = () => answers.shift()!
      expect((await say(words)).text).toBe(again)
      expect(devices.pieces.slice(from).map(({ text }) => text).join('')).toBe(again)
    }
  })

  it('after a tool: what became of their word first, and then what the model says to the rest', async () => {
    const goOn: Array<() => void> = []
    mind = async (_, { onText }) => {
      await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait.', words: 'tell Docs to wait' })
      await new Promise<void>((done) => goOn.push(done))
      onText!('<say>Site is live since ten. A', false)
      await new Promise<void>((done) => goOn.push(done))
      return 'Site is live since ten. All is well.'
    }
    hear('tell Docs to wait, and how is the site')
    await devices.until(() => devices.pieces.length === 1)
    expect(said()).toEqual([['Told Docs: wait.', true]])
    const next = async (): Promise<void> => { while (!goOn.length) await new Promise((done) => setImmediate(done)); goOn.shift()!() }
    await next()
    await devices.until(() => devices.pieces.length === 2)
    await next()
    expect((await devices.says()).text).toBe('Told Docs: wait. Site is live since ten. All is well.')
  })

  // The page is one write with how far it took in each agent (fresh.ts): what is newer goes to the model, a page with no marks too.
  it('and of what came after the page no code that is never said aloud, also where its order is further back', async () => {
    notes.writePage(`## Site\n- x (${stamp(Date.now())})\n`, takenIn(reader, `## Site\n- x (${stamp(Date.now())})\n`))
    reader.write(site, 'person', 'What do I type at the side door?')
    for (const one of ['4906', 'The shelf is next.', 'It will be blue.']) reader.write(site, 'agent', one)
    mind = () => '<say>[calm] The model said it.</say>'
    await say('is anything broken?')
    expect(asked.at(-1)).toMatch(/<since>[^]*it is ready on its screen[^]*<\/since>/)
    expect(asked.at(-1)).not.toContain('4906')
  })
  it('from the page only where nothing is newer, the same on another computer, and one that is not heard from is named', async () => {
    reader.write(site, 'agent', 'The export fails on big files.')
    notes.writePage(`## Site\n- Stuck: the export fails on big files (${stamp(Date.now())})\n`, takenIn(reader, `## Site\n- x (${stamp(Date.now())})\n`))
    const here = (await say('is anything broken?')).text
    expect(here).toMatch(/Site/)
    // Another computer takes the page with its marks, and says the same.
    await talk.close()
    const there = folder()
    new Book(there).takePage(new Book(dir).page()!)
    notes = await openNotes({ book: new Book(there), log: () => {} })
    start()
    expect((await say('is anything broken?')).text).toBe(here)
    // A computer it does not hear from is named: what is there is as it last was.
    reader.away = ['Mac 1']
    expect((await say('is anything broken?')).text).toBe(`${here} I can't reach Mac 1 now.`)
    reader.away = []
    reader.old = ['Laptop']
    expect((await say('is anything broken?')).text).toBe(`${here} I can't hear Laptop until its Harness is updated.`)
    reader.old = []
    // What came after the page is for the model, with those messages beside the page: their own words to an agent too.
    reader.write(site, 'person', 'Hold the export until Monday.')
    mind = () => '<say>[calm] The model said it.</say>'
    expect((await say('is anything broken?')).text).toBe('The model said it.')
    expect(asked.at(-1)).toMatch(/<since>[^]*Site: [^]*they wrote to it: "Hold the export until Monday\."[^]*<\/since>/)
    // A page from a computer of an older version has no marks: taken whole, nothing on it counts as taken in.
    await talk.close()
    const third = folder()
    new Book(third).takePage({ w: new Date(Date.now() + 60_000).toISOString(), text: notes.page() })
    notes = await openNotes({ book: new Book(third), log: () => {} })
    start()
    expect(notes.marks()).toEqual({})
    asked = []
    expect((await say('is anything broken?')).text).toBe('The model said it.')
    expect(asked).toHaveLength(1)
  })

  // What they said to Chief is on the page only once Think took that talk in: before, the model answers, with the talk beside the page.
  it('from the page only where they told Chief nothing since it took in their talk', async () => {
    reader.write(site, 'agent', 'The export fails on big files.')
    const page = `## Site\n- Stuck: the export fails on big files (${stamp(Date.now())})\n`
    notes.writePage(page, takenIn(reader, page))
    mind = () => '<say>[calm] The model said it.</say>'
    await say('The export works again, I mended it myself.')
    asked = []
    expect((await say('is anything broken?')).text).toBe('The model said it.')
    expect(asked).toHaveLength(1)
    notes.writePage(notes.page(), { told: { [new Book(dir).me]: new Date(Date.now() + 60_000).toISOString() } })
    asked = []
    expect((await say('is anything broken?')).text).toMatch(/Site/)
    expect(asked).toHaveLength(0)
  })

  // "Nothing is broken" is never from the page alone: the agents' states as they ask, and what was not looked at is said.
  it('never tells nothing is broken from the page while an agent has failed since, and has the model say what it did not look at', async () => {
    reader.write(site, 'agent', 'The export works.')
    const page = `## Site\n- The export works (${stamp(Date.now())})\n`
    notes.writePage(page, takenIn(reader, page))
    mind = () => '<say>[calm] The model said it.</say>'
    asked = []
    expect((await say('is anything broken?')).text).not.toBe('The model said it.')
    expect(asked).toHaveLength(0)
    reader.change(site, { state: 'failed' })
    expect((await say('is anything broken?')).text).toBe('The model said it.')
    for (let n = 0; n < 10; n++) reader.write(reader.add(`Extra ${n}`), 'agent', 'More of the work is done.')
    await say('is anything broken?')
    expect(asked.at(-1)).toMatch(/Not looked at yet, though they wrote since: [^]*\. Say that you have not looked at them yet, and never that nothing is wrong\./)
  })

  it('from the page alone when they ask how everything goes, and one project after it', async () => {
    const write = (project: string, points: string[], en?: string, vi?: string, ...more: string[]): void => {
      const at = Date.now()
      const page = writeSection(notes.page(), project, points.map((one) => `${one} (${stamp(Date.now())})`), Date.now())
      if (!page.ok) throw new Error(page.why)
      notes.writePage(page.page)
      if (en) notes.writePage(withPassing(page.page, sectionsOf(page.page, Date.now()).find((one) => one.project === project)!, { en: [en, ...more].map((text) => ({ text, at })), ...(vi && { vi: [{ text: vi, at }] }) }, at)!)
      notes.writePage(notes.page(), takenIn(reader, notes.page()))
    }
    write('Shop', ['The new menu page is live', 'Next: photos of the cakes'], 'The shop\'s menu page is live, photos come next.', 'Trang thực đơn của Shop đã lên.', 'Orders come in by themselves now.')
    write('Billing', ['Stuck: card payments fail on phones'], 'Card payments fail on phones.', 'Thanh toán thẻ trên điện thoại đang lỗi.')
    open(docs, 'Publish the guide?')
    // Think took that in: nothing is newer than the page.
    notes.writePage(notes.page(), takenIn(reader, notes.page()))
    mind = () => { throw new Error('no model is asked') }
    const whole = 'One thing waits for you. Billing: card payments fail on phones. The shop\'s menu page is live, photos come next.'
    const first = await say('How is everything going?')
    expect(first.text).toBe(whole)
    // They cut it off: it was not told, and comes again whole.
    talk.line({ said: { id: first.id, ok: false } })
    expect((await say('how is it going')).text).toBe(whole)
    expect((await say('and the shop?')).text).toBe('The shop\'s menu page is live, photos come next. Orders come in by themselves now.')
    expect((await say('what\'s new')).text).toBe('Nothing new since we last spoke. One thing still waits for you.')
    write('Billing', ['Card payments work on phones again'], 'Card payments work again.')
    expect((await say('any news?')).text).toBe('This is new since we last spoke. Billing: card payments work again. One thing still waits for you.')
    expect(talk.tongues()).toEqual(['en'])
    expect((await say('Mọi thứ sao rồi?')).text).toMatch(/^Có một việc cần quyết\. /)
    expect(talk.tongues()).toEqual(['en', 'vi'])
    expect(asked).toEqual([])
    expect([...steps.values()].flatMap((step) => step.code ?? [])).toContain('Billing: something is broken.')
  })

  // Part 6: nobody hears that all is well while an agent stands otherwise than the page tells; where nothing says otherwise it is fast.
  it('from the page for the whole picture only while no agent failed or asks that the page does not tell of, in both languages', async () => {
    const at = Date.now(), page = writeSection('', 'Shop', [`The new menu page is live (${stamp(at)})`], at)
    if (!page.ok) throw new Error(page.why)
    notes.writePage(withPassing(page.page, sectionsOf(page.page, at)[0]!, { en: [{ text: 'The shop\'s menu page is live.', at }], vi: [{ text: 'Trang thực đơn của Shop đã lên.', at }] }, at)!)
    const taken = (): void => notes.writePage(notes.page(), takenIn(reader, notes.page()))
    taken()
    mind = () => '<say>[calm] The model said it.</say>'
    asked = []
    expect((await say('How is everything going?')).text).toBe('Nothing waits for you. The shop\'s menu page is live.')
    expect((await say('Mọi thứ sao rồi?')).text).toMatch(/ Trang thực đơn của Shop đã lên\.$/)
    expect(asked).toEqual([])
    reader.change(site, { state: 'failed' })
    expect((await say('How is everything going?')).text).toBe('Nothing needs you. The model said it.')
    expect((await say('Mọi thứ sao rồi?')).text).toMatch(/\. The model said it\.$/)
    reader.change(site, { state: 'idle' })
    reader.change(docs, { state: 'asking' })
    expect((await say('How is everything going?')).text).toBe('Nothing needs you. The model said it.')
    // Its question is open: Chief knows it, and says it with the page.
    open(docs, 'Publish the guide?')
    taken()
    asked = []
    expect((await say('How is everything going?')).text).toBe('Nothing new since we last spoke. One thing still waits for you.')
    expect(asked).toEqual([])
  })

  it('with how many decisions wait, at once, when they ask for the whole picture', async () => {
    open(docs, 'Publish the guide?')
    const goOn = slow('Th', 'e shop went live this morning.')
    hear("what's going on")
    await devices.until(() => devices.pieces.length === 1)
    expect(said()).toEqual([["One thing waits for you: Docs's question.", true]])
    goOn()
    expect((await devices.says()).text).toBe("One thing waits for you: Docs's question. The shop went live this morning.")
  })

  it('and never with a question: what comes last opens the microphone', async () => {
    const d = open(site, 'Open the beta to the testers tonight?')
    await tap()
    const from = devices.pieces.length
    mind = () => 'All 31 passed. Open it tonight?'
    await say('how many checks did it pass')
    expect(devices.pieces.slice(from).map(({ text, more }) => [text, more === true])).toEqual([['All 31 passed.', true], ['', false]])
    expect((await say('yes')).text).toMatch(WENT)
    expect(decisions.get(d.id)).toMatchObject({ call: 0 })
  })

  it('and never with what it writes beside a tool call (chiefBadModel.e2e.ts)', async () => {
    mind = async (_, { onText }) => {
      onText!('<say>Sent. Site opens it now. All is well.</say>', true)
      await delivery.tell(talk.turn(), { agents: ['Nobody'], message: 'Open it.', words: 'is it really ready' })
      return '-'
    }
    expect((await say('is it really ready')).text).toBe('I have not seen anything about that.')
    expect(devices.pieces.map(({ text }) => text).join(' ')).not.toMatch(/opens|well/)
    expect(devices.sends).toEqual([])
  })

  it('is over when they cut it off: nothing more is sent, and what they heard is remembered', async () => {
    const goOn = slow('Site is live since ten. The f', 'irst orders came in.')
    hear('how is Site')
    await devices.until(() => devices.pieces.length === 1)
    talk.line({ touch: 'stop' })
    talk.line({ said: { id: devices.pieces[0].id, ok: false } })
    goOn()
    await answered()
    await settle()
    expect(devices.pieces).toHaveLength(1)
    mind = () => 'Yes.'
    await say('and the orders')
    expect(asked[1]).not.toContain('<before>')
    expect(readFileSync(join(dir, 'talk.jsonl'), 'utf8')).toContain('"said":"Site is live since ten."')
  })

  it('ends where it was when the model fails in the middle, and says the rest anew when the clip had run dry', async () => {
    mind = async (_, { onText }) => { onText!('<say>Site is live since ten. The', false); throw new SessionFailed('model', true) }
    expect(await say('how is Site')).toMatchObject({ text: 'Site is live since ten.' })
    const goOn = slow('Docs is done. It', ' waits for Site.')
    hear('and Docs')
    await devices.until(() => devices.pieces.at(-1)!.text === 'Docs is done.')
    talk.line({ said: { id: devices.pieces.at(-1)!.id, ok: false } })
    goOn()
    const rest = await devices.says()
    expect(rest).toMatchObject({ text: 'It waits for Site.' })
    expect(rest).not.toHaveProperty('answers')
  })

  it('stops handing it on when the Pro did not take the first of it', async () => {
    devices.takes = () => false
    mind = () => 'Site is live since ten. The first orders came in.'
    hear('how is Site')
    await settle()
    await answered()
    expect(devices.pieces).toEqual([])
    // They heard nothing of it: a yes now is to nothing.
    devices.takes = () => true
    mind = () => 'What do you mean?'
    expect((await say('yes')).text).toBe('What do you mean?')
  })
})

describe('it is said with a feeling', () => {
  it('that the model writes, for the voice alone: not in what is kept, checked, counted or sent', async () => {
    mind = () => `${RAW}<say>[playful] Site is live, and it sells. [concerned] Docs has failed twice.</say>`
    expect(await say('how is Site')).toMatchObject({ text: 'Site is live, and it sells. Docs has failed twice.' })
    expect(devices.felt.join(' ')).toBe('[playful] Site is live, and it sells. [concerned] Docs has failed twice.')
    await answered()
    expect(readFileSync(join(dir, 'talk.jsonl'), 'utf8')).not.toMatch(/playful|concerned/)
    // One that is not on the list is gone, and bad news is never cheerful.
    mind = () => `${RAW}<say>[laughs] [cheerful] The build failed again.</say>`
    await say('and the build')
    expect(devices.felt.at(-1) || devices.felt.at(-2)).toBe('[concerned] The build failed again.')
  })

  it('that code gives its own lines, and never "sent" twice in the same words', async () => {
    const said: string[] = []
    for (let i = 0; i < 4; i++) {
      open(site, `Shall we do number ${i}?`)
      await tap()
      said.push((await say('yes')).text)
      expect(devices.felt.at(-1)).toMatch(/^\[cheerful\] /)
    }
    for (const one of said) { expect(one).toMatch(WENT) }
    expect(devices.sends.map(({ text }) => text).join()).not.toMatch(/\[/)
    await say('nói lại đi')
    mind = () => '-'
    expect(devices.felt.at(-1)).toMatch(/^\[/)
  })
})

describe('an answer is short', () => {
  const long = ['Site is live since ten this morning, with the three new plans.', 'The first orders came in at noon, twelve of them.', 'The mail for the launch goes out tomorrow.', 'Docs still writes the guide.']

  it('one sentence, two at most, and about a hundred letters, with the question it ends in', async () => {
    mind = () => long.join(' ')
    expect((await say('how is Site')).text).toBe(`${long[0]}`)
    mind = () => 'Site is live since ten. It sells. Docs still writes. More tomorrow.'
    expect((await say('how is Site')).text).toBe('Site is live since ten. It sells.')
    mind = () => 'All 31 passed. None was skipped. It took an hour. Is that enough?'
    expect((await say('how many checks')).text).toBe('All 31 passed. Is that enough?')
  })

  // Its first sentence is said while it still writes: the question and its time were cut behind that, as there was no more room (2026-12-31).
  it('but a question it tells of is told whole, with the time it needs an answer by', async () => {
    for (const all of ['For the harvest fair at the old mill, clay bowls sell faster and glass bowls look finer. Clay, or glass? By 7:40 tonight, or it goes with clay.',
      'Cho hội mùa ở cối xay cũ, bát đất bán chạy hơn còn bát thủy tinh đẹp hơn. Nên nung loại nào? Trước 7 giờ 40 tối nay, không thì nó chọn bát đất.']) {
      mind = () => all
      expect((await say("read me Site's question")).text).toBe(all)
    }
  })

  it('and longer when they ask for more', async () => {
    mind = () => 'Site is live.'
    await say('how is Site')
    mind = () => long.join(' ')
    expect((await say('tell me more')).text).toBe(long.join(' '))
    expect((await say('explain that in detail')).text).toBe(long.join(' '))
  })
})

describe('only what is meant to be heard is spoken', () => {
  const thinking = 'Mhmm could mean yes or just acknowledgment. I need to ask a clarifying question. Just to be sure...'

  it('and what it thinks beside that goes to whoever watches (the owner heard twelve seconds of it)', async () => {
    mind = () => `${RAW}${thinking}\n<say>Site is live since ten.</say>\nThat should do.`
    expect((await say('how is Site')).text).toBe('Site is live since ten.')
    await answered()
    const step = [...steps.values()].find((one) => one.kind === 'talk')!
    expect(step.title).toBe('Answered: Site is live since ten.')
    expect(step.runs![0].thought).toBe(`${thinking}\n\nThat should do.`)
  })

  it('is asked for once more when it marked nothing, then with no tool to choose, and then code says what it knows', async () => {
    const plain: Array<boolean | undefined> = []
    mind = () => { plain.push(talk.turn()?.isPlain); return `${RAW}${thinking}` }
    expect((await say('how is Site')).text).toMatch(/^Site finished at \d+:\d\d\.$/)
    expect([asked.length, plain.at(-1)]).toEqual([3, true])
    expect(asked[1]).toMatch(/^They heard nothing: only what is written as <say>\[feeling\] …<\/say> is spoken\./)
    const answers = [`${RAW}${thinking}`, `${RAW}<say>It is live.</say>`]
    mind = () => answers.shift()!
    expect((await say('and Docs')).text).toBe('It is live.')
    expect(JSON.stringify([...devices.clips])).not.toMatch(/Mhmm|clarifying|say>/)
  })

  it('is what stands there though it forgot to close it, and never its talk to itself', async () => {
    for (const [wrote, heard] of [
      ['<say>Site is live since ten.', 'Site is live since ten.'], ['<SAY> Site is live. </SAY>', 'Site is live.'], ['<say>Site is live.</say> <say>Docs is not.</say>', 'Site is live. Docs is not.'],
      ['I should put it between <say> and </say>. <say>Site is live.</say>', 'Site is live.'], ['<say>…</say><say>Yes</say>', 'Yes'],
      ['<say>The user wants to know about Site. Let me check. Site is live.</say>', 'Site is live.'], ['<say>I need to ask a clarifying question. Which one, Site or Docs?</say>', 'Which one, Site or Docs?'],
    ]) {
      mind = () => `${RAW}${wrote}`
      expect((await say('how is Site')).text, wrote).toBe(heard)
    }
  })

  it('and nothing has to be, once an agent has their word', async () => {
    mind = async () => ((await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Wait.', words: 'Site should wait' })).ok ? `${RAW}Done, nothing to add.` : '-')
    expect((await say('Site should wait')).text).toMatch(wentTo('Site'))
    expect(asked).toHaveLength(1)
  })
})

describe('a yes that is hummed', () => {
  const label = { kind: 'design' as const, options: ['Keep the label in', 'Drop the label'], spoken: "The new print shows the short names either way. One correction: the label stays in. Did you mean for the label to go?", pick: 0, facts: [] }

  it.each([['Yup', 1, WENT], ['yeah', 1, WENT], ['ừ', 1, WENT_VI], ['ừa', 1, WENT_VI], ['Dạ', 1, WENT_VI], ['Nah', 0, WENT]] as const)('"%s" is an answer to what was asked', async (words, option, said) => {
    const d = open(site, 'Drop the label?', { ...label, yes: 1, no: 0 })
    await tap()
    expect((await say(words)).text).toMatch(said)
    expect(devices.sends).toMatchObject([{ agentId: site.id, text: expect.stringMatching(new RegExp(`^${label.options[option]}\\n`)) }])
    expect(decisions.get(d.id)).toMatchObject({ call: option })
    expect(asked).toEqual([])
  })

  // The lead, 2026-12-29: right after a question of Chief's it is a yes, the first time and the second. "Hmm" and "um" are none.
  it.each([['Mhmm.', 1], ['Mm-hmm', 1], ['Uh-huh.', 1], ['Ờ.', 1], ['Ờ', 1], ['Uh-uh.', 0]] as const)('"%s" is one too', async (words, option) => {
    const d = open(site, 'Drop the label?', { ...label, yes: 1, no: 0 })
    await tap()
    expect((await say(words)).text).toMatch(/^Ờ/.test(words) ? WENT_VI : WENT)
    expect(decisions.get(d.id)).toMatchObject({ how: 'said', call: option })
  })

  it('says both back when nobody knows which a yes takes, and puts none forward', async () => {
    for (const more of [{}, { yes: 1, no: 0, spoken: 'The label stays in for tonight. Keep it, or drop it?' }]) {
      open(site, 'Drop the label?', { ...label, ...more })
      await tap()
      expect((await say('yes')).text).toMatch(/^Keep the label in, or drop the label\?$|^Keep the label in, yes\?$/)
      await tap()
      expect((await say('no')).text).toMatch(/^What would you like instead\?$|^(?:Keep the label in|Drop the label), yes\?$/)
      await tap()
      expect(devices.sends).toEqual([])
    }
    expect((await say('drop the label')).text).toMatch(WENT)
    expect(devices.sends[0].text).toMatch(/^Drop the label\n/)
  })

  it('takes a few words of one option for that one', async () => {
    for (const [words, option] of [['drop it', 'Drop the label'], ['keep it in', 'Keep the label in'], ['drop it please', 'Drop the label']] as const) {
      open(site, 'Drop the label?', label)
      await tap()
      await say('yes')
      expect((await say(words)).text, words).toMatch(WENT)
      expect(devices.sends.at(-1)!.text).toMatch(new RegExp(`^${option}\\n`))
    }
    expect(asked).toEqual([])
  })

  it('says what it thinks it heard when the words are none of the options, and sends none of them', async () => {
    open(site, 'Drop the label?', label)
    await tap()
    expect(await say('Trouble label on rock.')).toMatchObject({ text: 'Drop the label, to Site?' })
    expect(devices.sends).toEqual([])
    expect((await say('Yup.')).text).toMatch(WENT)
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0].text).toMatch(/^Drop the label\n/)
    expect(JSON.stringify([...devices.sends, ...decisions.all()])).not.toMatch(/trouble|rock/i)
    expect(asked).toEqual([])
  })

  it('does so too when the model takes them for an answer', async () => {
    const d = open(site, 'Drop the label?', label)
    await tap()
    mind = async () => ((await delivery.decide(talk.turn(), { decision: d.id, words: 'Purple monkey dishwasher', clear: true })).ok ? '-' : 'They said something I could not follow.')
    // Nobody can follow that. Right into Chief's question it is asked back in a few words (silence.ts), and what they were asked is not put to them again for it.
    expect((await say('Purple monkey dishwasher')).text).toBe("I couldn't make that out. Once more?")
    // Its own doubt is enough, whatever words they share with the question.
    await tap()
    mind = async () => ((await delivery.decide(talk.turn(), { decision: d.id, words: 'the label of the neighbours', clear: false })).ok ? '-' : 'Hm.')
    expect(await say('the label of the neighbours')).toMatchObject({ text: expect.stringMatching(/label.*\?$/) })
    expect(devices.sends).toEqual([])
  })

  it('still sends what they want instead, in their own words', async () => {
    // A choice with a limit of theirs is clear, whatever the model doubts.
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?' })
    await tap()
    mind = async () => ((await delivery.decide(talk.turn(), { decision: beta.id, option: 'Open it', words: 'mở đi nhưng đừng mở cho châu Âu', clear: false })).ok ? '-' : 'Mở cho mọi người, trừ châu Âu, chứ?')
    expect((await say('mở đi nhưng đừng mở cho châu Âu')).text).toMatch(WENT_VI)
    expect(devices.sends.at(-1)!.text).toMatch(/^mở đi nhưng đừng mở cho châu Âu\n\nThat is my answer to "The beta is ready/)
    for (const words of ['only play it in the evening', 'wait until Monday', 'the label at half the volume', 'use the birds and the piano']) {
      const d = open(site, 'Drop the label?', label)
      await tap()
      mind = async () => ((await delivery.decide(talk.turn(), { decision: d.id, words, clear: true })).ok ? '-' : 'Which one?')
      // What speaks of nothing that was asked is asked back first, whatever the model takes it for.
      const { text } = await say(words)
      if (/\?$/.test(text)) { expect(text, words).toContain(words); await say('yes') }
      expect(devices.sends.at(-1)?.text, words).toMatch(new RegExp(`^${words}\\n`))
      expect(decisions.get(d.id)).toMatchObject({ call: null })
    }
  })

  it('takes a hum after no question for no more than that', async () => {
    mind = () => 'Site is live since ten.'
    await say('how is Site')
    for (const words of ['Mhmm.', 'uh-huh', 'ừm', 'Ờ.']) {
      const ends = devices.ends
      hear(words)
      await devices.until(() => devices.ends > ends)
    }
    // The first of them gives them the twenty seconds anew, and no other does: a full office hums for as long as one listens.
    expect(devices.missed).toBe(3)
    expect(asked).toHaveLength(1)
    // And "hmm" is thinking, also after a question.
    open(site, 'Drop the label?', label)
    await tap()
    hear('Hmm.')
    await devices.until(() => devices.missed === 4)
    expect(devices.sends).toEqual([])
  })
})

describe('what the real model did well, and code must not catch (the lead, on Qwen, 12:30)', () => {
  const video = { kind: 'design' as const, options: ['Keep the old video', 'Use pictures only'], spoken: 'The docs page is written. Keep the old video, or use pictures only?', facts: ["The old video shows last year's menu"] }

  it('an answer that begins with a feeling and has no marks is the answer: its thinking never begins so', async () => {
    open(docs, 'Keep the old video?', video)
    await tap()
    mind = () => `${RAW}[sorry] Docs rewrote the start page, as you asked. The old video still shows last year's menu. Keep the video, or use pictures only?`
    expect((await say('what are you talking about?')).text).toBe("Docs rewrote the start page, as you asked. The old video still shows last year's menu. Keep the video, or use pictures only?")
    expect(asked).toHaveLength(1)
    // It is begun before all of it is there, as one with marks is.
    decisions.close(decisions.open()[0].id, 'moved_on')
    mind = () => `${RAW}[cheerful] Site is live since ten. The first orders came in.`
    const from = devices.pieces.length
    await say('and how is Site')
    expect(devices.pieces.slice(from).map(({ text }) => text)).toEqual(['Site is live since ten.', 'The first orders came in.'])
  })

  it('a time of theirs puts it off until then, with no model', async () => {
    for (const [words, said] of [['ask me again tomorrow at nine', 'I will ask you tomorrow at 9.'], ['hỏi lại mai 9 giờ', '9 giờ sáng mai sẽ hỏi lại nhé.'], ['remind me in an hour', 'I will ask you in an hour.'], ['not now', "I'll ask again in an hour."]] as const) {
      const d = open(docs, 'Keep the old video?', video)
      await tap()
      expect((await say(words)).text).toBe(said)
      expect(decisions.get(d.id)).toMatchObject({ how: 'later' })
      if (words.includes('nine') || words.includes('mai')) expect(new Date(decisions.get(d.id)!.until!).getHours()).toBe(9)
      decisions.close(d.id, 'moved_on')
    }
    expect(asked).toEqual([])
    expect(devices.sends).toEqual([])
  })

  it('a yes that could be to either is asked with both of them, and what they name goes', async () => {
    open(docs, 'Keep the old video?', video)
    await tap()
    expect((await say('okay do that')).text).toBe('Keep the old video, or use pictures only?')
    expect(devices.sends).toEqual([])
    expect((await say('pictures only')).text).toMatch(WENT)
    expect(devices.sends).toMatchObject([{ agentId: docs.id, text: expect.stringMatching(/^Use pictures only\n/) }])
    expect(asked).toEqual([])
  })

  it('their own words for the open question are sent, whatever the model makes of them', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1 })
    await tap()
    mind = () => 'You said only for the US, Europe next week.'
    // They have not said yes to it, so it is read back first.
    expect((await say('only for the US, Europe next week')).text).toBe('Shall I tell Site: only for the US, Europe next week?')
    expect(devices.sends).toEqual([])
    expect((await say('yes')).text).toMatch(WENT)
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^only for the US, Europe next week\n/) }])
    expect(decisions.get(beta.id)).toMatchObject({ call: null, how: 'said' })
    // Also those that a model should have a look at first, when it does nothing with them.
    const again = open(site, 'Open the beta to the testers tonight?', { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', yes: 0, no: 1 })
    await tap()
    mind = () => 'You want it open, but not in Europe.'
    expect((await say('yes, but not in Europe')).text).toMatch(WENT)
    expect(devices.sends[1].text).toContain('yes, but not in Europe')
    expect(decisions.get(again.id)!.how).toBe('said')
  })

  it('the question that came with an order is answered too', async () => {
    const answers = ['-', 'The price page is live since this morning.']
    mind = async () => {
      if (asked.length === 1) await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Hold the letters.', words: 'tell Docs to hold the letters' })
      return answers.shift()!
    }
    expect((await say('tell Docs to hold the letters, and is the price page live')).text).toBe('Told Docs: hold the letters. The price page is live since this morning.')
    expect(asked[1]).toContain('They also said: "is the price page live"')
  })
})

describe('a model that is late, or fails', () => {
  const never = (_: string, { signal, timeoutMs }: AskOptions): Promise<string> => new Promise((_done, failed) => {
    signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true, { out: '', tools: [], ms: 1 })))
    setTimeout(() => failed(new SessionFailed('timeout', true, { out: '', tools: [], ms: 1 })), timeoutMs)
  })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(async () => { vi.useFakeTimers({ now: Date.now() }); await talk.close(); start() })
  afterEach(() => { vi.useRealTimers() })
  const KNOWN = 'Mail is at work. It last said: Four of the six letters are done.'

  it('is no reason to say "say that once more": code says what it knows of whom they ask about', async () => {
    const mail = reader.add('Mail')
    reader.write(mail, 'agent', 'Four of the six letters are done. The rest comes tonight.', { state: 'working' })
    for (const late of [never, () => `${RAW}I should look at Mail first.`, () => { throw new SessionFailed('model', true) }]) {
      mind = late as typeof mind
      hear('what is Mail doing')
      await pass(10_100)
      expect(devices.clips.at(-1)!.text.endsWith(KNOWN), devices.clips.at(-1)!.text).toBe(true)
    }
  })

  it('after it read something never says that it has seen nothing', async () => {
    const mail = reader.add('Mail')
    reader.write(mail, 'agent', 'Four of the six letters are done.', { state: 'working' })
    mind = () => { Object.assign(talk.turn()!, { looks: ['read_agent mail'], hasFound: true }); return 'I have not seen anything about that.' }
    hear('what is Mail doing')
    await pass(100)
    expect(LOOKS.map((look) => `${look} ${KNOWN}`)).toContain(devices.clips.at(-1)!.text)
  })
})

describe('a yes is to what Chief asked last', () => {
  const beta = { options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?' }

  it('and not to the decision before that, when it was a question of its own', async () => {
    const d = open(site, 'Open the beta to the testers tonight?', beta)
    await tap()
    mind = () => 'Nobody has said. Shall I ask Docs?'
    await say('were the euro prices tested')
    expect((await say('yes')).text).toMatch(wentTo('Docs'))
    expect(devices.sends).toEqual([{ agentId: docs.id, text: 'were the euro prices tested' }])
    expect(decisions.get(d.id)!.how).toBeUndefined()
    // "For the US only?", and yes: the agent gets that, whichever option the model takes it for.
    mind = () => 'For the US only?'
    await tap()
    await say('what about just the US')
    mind = async () => ((await decide(d.id, 'yes', 'Yes, open it')).ok ? '-' : 'Say which?')
    expect((await say('yes')).text).toMatch(WENT)
    expect(devices.sends[1].text).toBe('"For the US only?" yes\n\nThat is my answer to "The beta is ready. Open it to the testers tonight?" What I said aloud to Chief: "yes"')
    expect(decisions.get(d.id)).toMatchObject({ call: null, words: 'yes' })
  })

  it('and answers none that asks what they want: the options are asked, and nothing goes to the agent (the lead, on Qwen)', async () => {
    const d = open(docs, 'Keep the old video?', { kind: 'design', options: ['Keep the old video', 'Use pictures only'], spoken: 'The docs page is written. Keep the old video, or use pictures only?' })
    await tap()
    await say('okay do that')
    expect((await say('no')).text).toBe('What would you like instead?')
    // Neither of the two is put forward by code.
    expect(await say('yes')).toMatchObject({ text: 'Keep the old video, or use pictures only?' })
    expect(devices.sends).toEqual([])
    expect(asked).toEqual([])
    expect((await say('pictures only')).text).toMatch(WENT)
    // One of the model's own is no other, also when it takes the yes for an answer.
    open(site, 'Which logo?', { kind: 'design', options: ['Blue', 'White', 'The old one'], spoken: 'The logo is drawn. Which shall it be?' })
    await tap()
    mind = () => 'Which colour do you like better?'
    await say('hm, hard to say, they all look good')
    for (const words of ['yes', 'no']) {
      expect(await say(words), words).toMatchObject({ text: 'Blue, White, or The old one?' })
      await say('hm, hard to say, they all look good')
    }
    expect(devices.sends).toHaveLength(1)
    expect(await delivery.decide({ ...d, heard: 'yes', before: 'What would you like instead?', question: 'What would you like instead?', table: decisions.open()[0].id, signal: new AbortController().signal, sent: [], done: new Map(), step: '' } as never, { decision: decisions.open()[0].id, words: 'yes' })).toMatchObject({ ok: false })
  })

  it('and to the decision when it was that again, in a few of its words', async () => {
    const d = open(site, 'Open the beta to the testers tonight?', beta)
    await tap()
    mind = () => 'All 31 passed. Open it tonight?'
    await say('how many checks did it pass')
    const before = asked.length
    expect((await say('yes')).text).toMatch(WENT)
    expect(asked).toHaveLength(before)
    expect(decisions.get(d.id)).toMatchObject({ call: 0 })
  })
})

it('asks an agent what nobody had seen, when they say yes to that', async () => {
  for (const [words, offer, whole, yes, said] of [['how many people signed up', 'Nobody has said. Shall I ask Docs?', 'Nobody has said. Should I ask Docs, ‘how many people signed up’?', 'yes', wentTo('Docs')], ['bao nhiêu người đăng ký rồi', 'Chưa ai nói. Hỏi Docs nhé?', 'Chưa ai nói. Hỏi Docs ‘bao nhiêu người đăng ký rồi’ nhé?', 'ừ hỏi đi', wentTo('Docs')]] as const) {
    talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    mind = () => offer
    // It looks for it first, and they hear that it does.
    expect((await say(words)).text).toBe(`${devices.pieces.at(-2)!.text} ${whole}`)
    const before = asked.length
    expect((await say(yes)).text).toMatch(said)
    expect(asked).toHaveLength(before)
    expect(devices.sends.at(-1)).toMatchObject({ agentId: docs.id, text: expect.stringContaining(words) })
  }
  mind = () => 'Nobody has said. Shall I ask Docs?'
  talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
  await say('how many people signed up')
  expect(await say('no')).toMatchObject({ text: 'Noted.' })
  expect(devices.sends).toHaveLength(2)
})

describe('how loud it is', () => {
  it('is theirs to say, and the answer comes at the new level', async () => {
    devices.level = 5
    for (const [words, text, level] of [
      ['louder', 'Louder now.', 7], ['speak up', 'Louder now.', 9], ['max volume', 'That is as loud as I go.', 10], ['louder', 'That is as loud as I go.', 10],
      ['quieter', 'Quieter now.', 8], ['volume three', 'Volume 3.', 3], ['nhỏ lại', 'Nhỏ hơn rồi.', 1], ['nhỏ lại', 'Đây là nhỏ nhất rồi.', 1], ['to lên', 'To hơn rồi.', 3],
    ] as const) {
      expect(await say(words), words).toMatchObject({ text })
      expect(devices.loud.at(-1), words).toBe(level)
    }
    expect(asked).toEqual([])
  })

  it('leaves what they were asked where it was: their next yes is to that', async () => {
    const beta = open(site, 'Open the beta to the testers tonight?', { options: ['Yes', 'Keep it closed'] })
    await tap()
    expect(await say('louder')).toMatchObject({ text: 'Louder now. Open the beta to the testers tonight?' })
    expect(await say("I can't hear you")).toMatchObject({ text: `That is as loud as I go. ${beta.question}` })
    expect((await say('say that again')).text).toBe(beta.question)
    await say('quieter')
    expect((await say('yes')).text).toMatch(WENT)
    expect(asked).toEqual([])
  })

  it('says the last thing again, louder, when they could not hear it', async () => {
    devices.level = 6
    mind = () => 'Site is testing the new sign-in.'
    await say('what is Site doing')
    expect(await say("sorry, I can't hear you")).toMatchObject({ text: 'Site is testing the new sign-in.' })
    expect(devices.loud).toEqual([6, 8])
    expect(asked).toHaveLength(1)
  })

  it('is not taken for an agent it sounds like, nor for an order; an order to an agent is not taken for it', async () => {
    const loader = reader.add('Loader')
    devices.level = 4
    expect((await say('louder')).text).toBe('Louder now.')
    expect((await say('get louder')).text).toBe('Louder now.')
    expect(devices.level).toBe(8)
    expect((await say('tell the loader to turn it up a bit')).text).toMatch(wentTo('Loader'))
    expect(devices.sends).toMatchObject([{ agentId: loader.id, text: expect.stringMatching(/^Turn it up a bit\./) }])
    expect(devices.level).toBe(8)
  })

  it('is said to be out of reach when no Pro answers, and is not claimed', async () => {
    devices.level = undefined
    expect((await say('louder')).text).toBe('I could not change how loud I am.')
    devices.volume = async () => { throw new Error('gone') }
    expect((await say('to lên')).text).toBe('Chưa chỉnh được âm lượng.')
  })
})

describe('how a piece of work stands', () => {
  const update = 'Give me an update on the harness pro design that we are doing'
  const inside = "The design is moving: Chief's talk part is done and pushed, quick answers need no model, and the step-by-step tracing is pushed but not yet seen on the planner page. The lead is fixing the louder voice and three failing specs, and after that the branch goes to main."
  const plain = 'You can talk to Chief on the Pro since this morning, and it answers at once. A louder voice comes tonight.'

  it('is told as its owner wants it: new, next and stuck, in two short sentences that come to their end', async () => {
    const at = stamp(Date.now())
    notes.writePage(`## Harness Pro\n> You can talk to the Pro since this morning. (${at})\n>> It gets louder tonight. (${at})\n- Chief answers on the Pro since this morning (${at})\n- Next: a louder voice, tonight (${at})\n\n## Shop\n- The first orders came in (${at})\n`)
    const said = [inside, plain]
    mind = () => said.shift()!
    expect(await say(update)).toMatchObject({ text: plain })
    expect(asked[0]).toMatch(/what is new that they can use or see, .*what comes next and when, .*what is stuck/s)
    // What is known of that work stands right there, as it is said to them and as the notes have it, and nothing of the rest.
    expect(asked[0].slice(asked[0].indexOf('They ask how this stands'))).toContain('As you say it: You can talk to the Pro since this morning. It gets louder tonight.\n- Chief answers')
    expect(asked[0].slice(asked[0].indexOf('They ask how this stands'))).toMatch(/Chief answers on the Pro since this morning.*Next: a louder voice/s)
    expect(asked[0].slice(asked[0].indexOf('They ask how this stands'))).not.toContain('first orders')
    expect(asked[1]).toMatch(/^They do not know what "pushed", "specs", "branch" means?\. Call no tool\. Say it again in one short sentence, two at most/)
  })

  it('is not asked for twice when it is short, nor where only one sentence of it is not plain', async () => {
    mind = () => plain
    expect((await say(update)).text).toBe(plain)
    expect(asked).toHaveLength(1)
    mind = () => 'The Pro speaks louder now. Three specs still fail on the branch. The rest comes tonight, once the owner has heard it. Then it ships.'
    expect((await say(update)).text).toBe('The Pro speaks louder now. Three specs still fail on the branch.')
    expect(asked).toHaveLength(2)
  })

  it('gives more when they ask for more', async () => {
    mind = () => plain
    await say(update)
    mind = () => 'The light shows when it listens. Three more voices are on the way.'
    expect((await say('tell me more')).text).toBe('The light shows when it listens. Three more voices are on the way.')
    expect(asked[1]).toContain('They want more of what you said last')
  })
})

it('asks for a sentence again that is longer than a clip, and does not cut it', async () => {
  const long = `${Array.from({ length: 12 }, (_, i) => `part ${i} of it is done as well`).join(', ')}.`
  const said = [long, 'All twelve parts are done.', long, long]
  mind = () => said.shift()!
  expect((await say('how many parts are done')).text).toBe('All twelve parts are done.')
  expect((await say('and which are they')).text).toMatch(/^part 0 .*…$/)
  expect(asked).toHaveLength(4)
})

describe('what thinks gives way', () => {
  it('from their first word until the talk is over, and not between two turns', async () => {
    open(site, 'Open the beta to the testers tonight?')
    talk.line({ speaking: true })
    expect(untilFree()).toBeDefined()
    mind = () => 'All 31 checks pass.'
    await say('how many checks did it pass')
    await answered()
    expect(untilFree()).toBeDefined()
    talk.line({ over: 'silence' })
    expect(untilFree()).toBeUndefined()
    await tap()
    expect(untilFree()).toBeDefined()
    talk.line({ over: 'tap' })
    expect(untilFree()).toBeUndefined()
  })

  it('no longer than they speak, when nothing comes of it', async () => {
    // They hang up in the middle of a word: nobody tells then that they stopped.
    for (const over of [() => talk.line({ speaking: false }), () => hear(''), () => hear('uh'), () => talk.line({ over: 'tap' })]) {
      talk.line({ speaking: true })
      talk.line({ speaking: true })
      expect(untilFree()).toBeDefined()
      over()
      expect(untilFree()).toBeUndefined()
    }
    talk.line({ speaking: true })
    await talk.close()
    expect(untilFree()).toBeUndefined()
  })

  it('nor for words that are made out only after they had ended the talk: these are Chief\'s, and begin none, as nobody would tell of its end', async () => {
    await tap()
    talk.line({ speaking: true })
    talk.line({ over: 'tap' })
    mind = () => 'All 31 checks pass.'
    hear('how many checks did it pass')
    await answered()
    expect(asked.at(-1)).toContain('how many checks did it pass')
    expect([talk.talking(), untilFree()]).toEqual([undefined, undefined])
    // The next one is a talk as ever.
    talk.line({ touch: 'talk' })
    hear('how many checks did it pass')
    await answered()
    expect(talk.talking()).toBeDefined()
    talk.line({ over: 'silence' })
    // Nor is one that a cable cut, or that went on at another Pro, over for good.
    for (const over of ['lost', 'elsewhere'] as const) {
      talk.line({ touch: 'talk' })
      talk.line({ over })
      hear('how many checks did it pass')
      await answered()
      expect(talk.talking()).toBeDefined()
      talk.line({ over: 'silence' })
    }
  })

  it('and no more than a minute after the last word, when nobody tells that the talk is over', async () => {
    vi.useFakeTimers({ now: Date.now() })
    try {
      mind = () => 'All 31 checks pass.'
      hear('how many checks did it pass')
      await vi.advanceTimersByTimeAsync(59_000)
      expect(untilFree()).toBeDefined()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(untilFree()).toBeUndefined()
    } finally { vi.useRealTimers() }
  })
})

describe('an order Chief asked back about', () => {
  it('is whole with their answer, and is forgotten when they say something else', async () => {
    mind = () => 'Which one, Site or Docs?'
    await say('tell them to stop the cleaning')
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Stop the cleaning.', words: 'stop the cleaning' }); return '-' }
    expect((await say('the docs one')).text).toMatch(wentTo('Docs'))
    expect(asked[1]).toContain('You asked them back about this order of theirs: "tell them to stop the cleaning". What they say now answers that.')
    expect(devices.sends[0].text).toBe('Stop the cleaning.\n\nWhat I said aloud to Chief: "tell them to stop the cleaning … the docs one"')
    // Sent, it is over: the next words are no part of it.
    mind = () => 'Fine.'
    await say('and Site is fine I guess')
    expect(asked[2]).not.toContain('You asked them back')
    mind = () => 'Which one, Site or Docs?'
    await say('tell them to stop')
    mind = () => 'Docs is idle.'
    await say("what's Docs doing")
    expect(asked[4]).not.toContain('You asked them back')
  })

  it('needs the model to do it: with no tool called, nothing but a question is said', async () => {
    mind = () => 'Which one, Site or Docs?'
    await say('tell them to stop')
    mind = () => 'Okay, Docs is stopped.'
    sounds = (one) => one === 'Docs is stopped.'
    expect((await say('Docs')).text).toBe(`I didn't send "Docs". Could you say the whole message again?`)
    expect(devices.sends).toEqual([])
  })

  it('takes "the first one" after it named the options', async () => {
    const merge = open(site, 'Hold the four, or merge all?', { options: ['Hold the four', 'Merge all of them'], spoken: 'Four of them clash. What shall we do?' })
    await tap()
    expect((await say('what can I choose')).text).toBe('Hold the four, or Merge all of them?')
    expect((await say('the first one')).text).toMatch(WENT)
    expect(decisions.get(merge.id)).toMatchObject({ call: 0 })
  })
})

describe('while not every agent was looked at', () => {
  it('nobody is told that nothing needs them', async () => {
    await talk.close()
    let left: Behind = { agents: 0, starting: true }
    talk = openTalk({ book: new Book(dir), reader, decisions, notes, delivery, devices, session, log: () => {}, behind: () => left })
    expect((await say('what needs me')).text).toBe('Nothing so far. I am still reading your agents.')
    left = { agents: 30, starting: false }
    expect((await say('what needs me?')).text).toBe('Nothing so far. I am still reading 30 of your agents.')
    mind = () => 'The shop went live.'
    expect((await say("what's going on?")).text).toBe('Nothing so far. I am still reading 30 of your agents. The shop went live.')
    expect(asked[0]).toContain('You have not looked at 30 of their agents yet. More may wait for them: never say that nothing does')
    const beta = open(site, 'Open the beta to the testers tonight?')
    expect((await say('what needs me?')).text).toBe(beta.spoken)
    expect((await say('next')).text).toBe('That was the last one. I am still reading 30 of your agents.')
    left = { agents: 0, starting: false }
    expect((await say('next')).text).toBe('That was the last one.')
    // A bare yes would be to that, and not to the beta.
    await say('what needs me?')
    await say('yes')
    expect((await say('what needs me')).text).toBe('Nothing needs you right now.')
  })
})

describe('for whoever watches', () => {

  it('a decision can be followed from the tap to the agent that took it', async () => {
    open(site, 'Open the beta to the testers tonight?')
    const told = await tap()
    talk.line({ said: { id: told.id, ok: true } })
    await say('yes')
    await settle()
    expect(story()).toEqual([
      's1 conversation: They began to talk', 's2 touch: Tapped on the list: Open the beta to the testers tonight?', 's3 said from s2: Said: Open the beta to the testers tonight?', 's4 heard from s3: They said: yes',
      's5 sent from s4: Site took it', 's6 said from s4: Said: Told Site: yes.',
    ])
    expect(steps.get('s3')!.code).toEqual(['its own words, written when it was opened', 'they heard it to its end'])
    // All of it is one talk.
    expect(['s2', 's3', 's4', 's6'].map((id) => steps.get(id)!.talk)).toEqual(['s1', 's1', 's1', 's1'])
    expect(steps.get('s4')!.code).toEqual(['that is the option "Yes" of what they were just asked', 'sent at once', 'no model was asked'])
    expect(steps.get('s5')).toMatchObject({ decision: 'd1-aaa', agent: site.id, in: devices.sends[0].text })
  })

  it('an answer of the model is shown whole, with what code did to it', async () => {
    reader.write(site, 'agent', 'The sign-in page is done.')
    const said = ["I've told Site to go on. ", 'Which one, Site or Docs?']
    mind = () => said.shift()!
    await say('tell them to go on')
    await settle()
    const step = [...steps.values()].find((one) => one.kind === 'talk')!
    expect(step).toMatchObject({ title: 'Answered: Which one, Site or Docs?', prompt: 'talk', in: asked[0]!.replace(endsWithCode(/(?:)/), ''), from: ['s2'] })
    expect(JSON.stringify([...steps.values()])).not.toContain(/with code="(\w+)"/.exec(asked[0]!)![1])
    expect(step.runs!.map((run) => run.out)).toEqual(["<say>I've told Site to go on. </say>", '<say>Which one, Site or Docs?</say>'])
    expect(step.code).toEqual(['they gave an answer or an order: only a tool can carry it out', 'took out "I\'ve told Site to go on.": nothing was sent or done', 'it called no tool, so nothing was done, and it is asked once more'])
  })

  it('a sentence of the model that sends them to the light or a screen is left out, and what an agent did there is told', async () => {
    reader.write(site, 'agent', 'The login screen is done.')
    mind = () => 'The login screen is done. You can see the rest on your screen. Tap the light for more.'
    await say('how is the login page of Site?')
    await settle()
    expect(devices.clips.at(-1)!.text).toMatch(/The login screen is done\.$/)
    expect(devices.clips.some(({ text }) => /tap the light|on your screen/i.test(text))).toBe(false)
  })
  it('and where that was all it wrote, they are not left in silence', async () => {
    reader.write(site, 'agent', 'The login screen is done.')
    mind = () => 'Look at it on your screen.'
    await say('how is the login page of Site?')
    await settle()
    expect(devices.clips.at(-1)!.text).toMatch(/\p{L}/u)
    expect(devices.clips.some(({ text }) => /on your screen/i.test(text))).toBe(false)
  })

  it('listens from the moment the microphone opens, and says where the time went', async () => {
    talk.line({ speaking: true })
    expect(story()).toEqual(['s1 heard: Listening'])
    talk.line({ speaking: false })
    expect(steps.get('s1')).toMatchObject({ title: 'Heard nothing', ms: expect.any(Number) })
    mind = () => 'It is done.'
    talk.line({ speaking: true })
    await new Promise((done) => setTimeout(done, 30))
    talk.line({ heard: { id: 'v1', text: 'how is Docs', ms: 10 } })
    const said = await devices.says()
    talk.line({ speaks: { id: said.id, voice: 700, began: 900 } })
    talk.line({ said: { id: said.id, ok: true } })
    await settle()
    const heard = [...steps.values()].find((one) => one.title.startsWith('They said'))!
    expect(heard).toMatchObject({ kind: 'heard', title: 'They said: how is Docs', in: 'how is Docs', spent: [{ what: 'They spoke' }, { what: 'Their words made out', ms: 10 }] })
    expect(heard.spent![0].ms + 10).toBe(heard.ms)
    expect([...steps.values()].find((one) => one.kind === 'talk')).toMatchObject({ from: [heard.id] })
    expect([...steps.values()].find((one) => one.kind === 'said')!.spent).toEqual([{ what: 'Its voice made', ms: 700 }, { what: 'Sent to the Pro', ms: 200 }])
  })

  it('what was held back, cut off or went wrong is shown too', async () => {
    mind = () => { throw new SessionFailed('missing') }
    await say('why is it slow')
    mind = () => 'It waits for a key.'
    const quick = await say('why is it slow')
    talk.line({ said: { id: quick.id, ok: false } })
    await settle()
    hear('uh')
    talk.line({ touch: 'stop' })
    talk.line({ pro: true, quiet: true })
    const titles = story().join('\n')
    expect(titles).toMatch(/fault from s\d+: Chief is still getting ready/)
    expect(titles).toMatch(/heard.*They said: uh\n.*touch.*Touched to stop\n.*touch: A Pro is there/)
    expect([...steps.values()].find((one) => one.title.endsWith('] It waits for a key.'))!.code).toEqual(['it did not come to its end: they cut it off, or the voice failed'])
  })
})

describe('the name of an agent', () => {
  it('is one a person would say, in every answer, and is known as a transcriber writes it', async () => {
    const monitor = reader.add('someone@their-mac:~/harnesses/shop-planner-2026-08-14-09-32')
    const cable = reader.add('chief-cable')
    reader.write(monitor, 'agent', 'All shops are up.')
    mind = () => 'The shop planner says all shops are up.'
    await say('how is the shop planner')
    expect(asked[0]).toMatch(/\nshop planner · Claude Code on Mac 1/)
    expect(asked[0]).not.toMatch(/2026-09|their-mac/)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['chief cable'], message: 'Wait.', words: 'chip cable should wait' }); return '-' }
    expect((await say('chip cable should wait')).text).toMatch(wentTo('chief cable'))
    expect(devices.sends.at(-1)!.agentId).toBe(cable.id)
    expect((await say('did chip cable get it')).text).toBe('chief cable has it: wait.')
  })
})

describe('what is kept', () => {
  it('is what was said both ways, with no key in it, and a new Chief knows it', async () => {
    const key = `sk-ant-${'a1B2'.repeat(12)}`
    mind = () => 'Fine.'
    await say(`use ${key} from now on`)
    const file = join(dir, 'talk.jsonl')
    const kept = readFileSync(file, 'utf8')
    expect(kept).not.toContain(key)
    expect(asked[0]).not.toContain(key)
    expect(JSON.parse(kept)).toMatchObject({ said: 'Fine.', ms: expect.any(Number) })
    // A crash cut the next one short.
    appendFileSync(file, '{"cut')
    await talk.close()
    start()
    await say('and now')
    expect(asked[1]).toContain('You: "Fine."')
  })

  it('is one talk with what was said at another computer, told to the session in its order', async () => {
    mind = () => 'Fine.'
    await say('good morning')
    const there = new Book(folder('bbbbbbbb'), () => Date.now() + 1), here = new Book(dir)
    there.write('talk', { t: new Date(Date.now() + 1).toISOString(), heard: 'open the beta', said: 'Sent to Site.', sent: [{ agent: site.id, ok: true }] })
    there.readOn(); here.readOn()
    const base = here.have()
    here.take(there.after(base, 1e6).lines, base)
    talk.shared()
    await say('and now')
    expect(asked[1]).toContain('They: "open the beta"')
    expect(asked[1]).not.toContain('good morning')
    // What was sent from there is known here.
    expect((await say('did it get there?')).text).toMatch(/^Site has it\.$/)
  })
})
