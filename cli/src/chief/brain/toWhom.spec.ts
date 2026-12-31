/** Whom words were for: the question the model gets, how its answer is read, and what the talk does with it. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { calledOf, nearer, openRoom, toWhom, type Overheard } from './toWhom.js'

describe('the question to the model', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ url: string; body: { messages: Array<{ content: string }>; max_tokens: number; logprobs: boolean } }>, says: Array<{ token: string; logprob: number }>, status: number
  beforeEach(() => {
    sent = []
    says = []
    status = 200
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => { sent.push({ url, body: JSON.parse(body) }); return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: says }] } }] }), { status }) })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (more: Partial<Overheard> = {}) => toWhom({ heard: 'the blue ones, over there', past: [], ...more }, model, new AbortController().signal)

  it('tells what was said before, what Chief said last and whether it asked something, and asks for one word', async () => {
    says = [{ token: 'room', logprob: -0.1 }]
    await ask({ past: [{ heard: 'how is Site', said: 'Site is live.' }, { heard: 'and Docs', said: 'Docs is done. Open it tonight?' }], before: { text: 'Docs is done. Open it tonight?', ago: 6_400 } })
    expect(sent[0]!.url).toMatch(/\/v1\/chat\/completions$/)
    expect(sent[0]!.body).toMatchObject({ max_tokens: 1, logprobs: true })
    expect(sent[0]!.body.messages[1]!.content).toBe('Before:\nThey: how is Site\nChief: Site is live.\nThey: and Docs\nChief spoke last, 6 seconds ago: "Docs is done. Open it tonight?"\nIt asked them that, and waits for an answer.\n\nHeard now: "the blue ones, over there"')
    await ask({ before: { text: 'Site is live.', ago: 9_000 } })
    expect(sent[1]!.body.messages[1]!.content).toBe('Chief spoke last, 9 seconds ago: "Site is live."\nIt asked them nothing.\n\nHeard now: "the blue ones, over there"')
  })
  it.each(["Hey, got a minute? It's about the poster.", 'Rảnh một phút không? Có bốn việc, tấm áp phích trước.'])('says that it asked them also where it went on after its question: "%s"', async (text) => {
    says = [{ token: 'chief', logprob: -0.1 }]
    await ask({ before: { text, ago: 4_000 } })
    expect(sent[0]!.body.messages[1]!.content).toContain('It asked them that, and waits for an answer.')
  })
  it('tells what others said in the last minute, and only then that two talks go on', async () => {
    says = [{ token: 'room', logprob: -0.1 }]
    await ask({ before: { text: 'Site is live.', ago: 9_000 }, room: ['is the shop open', 'until six'] })
    await ask()
    const [told, alone] = sent.map(({ body }) => body.messages.map(({ content }) => content))
    expect(told![1]).toContain('Other people in the room said in the last minute:\nSomebody: is the shop open\nSomebody: until six\nSo two talks go on side by side')
    expect(told![1]!.endsWith('Heard now: "the blue ones, over there"')).toBe(true)
    expect(alone!.join()).not.toContain('side by side')
    expect(alone![0]).toBe(told![0])
  })
  it('begins with the names of their agents, where there are any', async () => {
    says = [{ token: 'chief', logprob: 0 }]
    await ask({ agents: ['Menu photos', 'Docs'], before: { text: 'Site is live.', ago: 9_000 } })
    await ask({ agents: [] })
    expect(sent.map(({ body }) => body.messages[1]!.content)).toEqual([
      'Their agents: Menu photos, Docs.\n\nChief spoke last, 9 seconds ago: "Site is live."\nIt asked them nothing.\n\nHeard now: "the blue ones, over there"', expect.not.stringContaining('agents'),
    ])
  })
  it('is told that they touched the device a moment ago, behind what Chief said last', async () => {
    says = [{ token: 'chief', logprob: 0 }]
    await ask({ isTouched: true, before: { text: 'Site is live.', ago: 9_000 }, room: ['is the shop open'] })
    expect(sent[0]!.body.messages[1]!.content).toMatch(/It asked them nothing\.\nThey touched the device a moment ago to talk with Chief, and these are the first words since\.\n\nOther people/)
  })
  it('those are the forty that they wrote to last, the newest first, and none that is gone', () => {
    const agents = Array.from({ length: 100 }, (_, i) => ({ name: `Agent ${i}`, state: i === 99 ? 'gone' as const : 'idle' as const, personAt: i < 10 ? '' : new Date(2026, 11, 1, i).toISOString() }))
    expect(calledOf(agents)).toEqual(Array.from({ length: 40 }, (_, i) => `Agent ${98 - i}`))
    expect(calledOf(agents.slice(0, 11))[0]).toBe('Agent 10')
  })
  it('gives how sure it is, over all the ways it may write the word', async () => {
    says = [{ token: 'chief', logprob: Math.log(0.5) }, { token: ' Chief', logprob: Math.log(0.1) }, { token: 'room', logprob: Math.log(0.3) }, { token: 'The', logprob: Math.log(0.1) }]
    expect(await ask()).toBeCloseTo(Math.log(0.6 / 0.3) + 0.5, 5)
    says = [{ token: 'room', logprob: 0 }]
    expect(await ask()).toBe(-5.5)
  })
  it.each([[-0.3, true], [-0.7, false]])('takes words of odds %f for Chief: %s', async (odds, isChiefs) => {
    says = [{ token: 'chief', logprob: odds - 0.1 }, { token: 'room', logprob: -0.1 }]
    expect((await ask())! >= 0).toBe(isChiefs)
  })
  // This model is one of others (outward.ts).
  it('tells no key', async () => {
    says = [{ token: 'room', logprob: 0 }]
    await ask({ heard: `the key is sk-ant-api03-${'Zq7'.repeat(20)}` })
    expect(sent[0]!.body.messages[1]!.content).not.toContain('Zq7Zq7')
  })
  it('gives nothing where the model told nothing: another word, an error, no answer', async () => {
    says = [{ token: 'Hello', logprob: 0 }]
    expect(await ask()).toBeUndefined()
    status = 500
    expect(await ask()).toBeUndefined()
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    expect(await ask()).toBeUndefined()
  })
  it('and a model of theirs, which gives no odds, is not asked', async () => {
    expect(await toWhom({ heard: 'the blue ones, over there', past: [] }, { ...model, isTheirs: true }, new AbortController().signal)).toBeUndefined()
    expect(sent).toEqual([])
  })
})

it('a voice counts against how loud theirs mostly is, once that is known, and never for more than the words can', () => {
  const theirs = [-20, -21, -19, -22, -20]
  expect(nearer(-20, theirs)).toBeCloseTo(1.2)
  expect(nearer(-32, theirs)).toBeCloseTo(-2.4)
  expect([nearer(-60, theirs), nearer(0, theirs)]).toEqual([-3, 3])
  expect([nearer(-32, []), nearer(undefined, theirs)]).toEqual([0, 0])
})

// Somebody new: five sentences are most of their first talk, and a yes from the next table was sent in it.
it('a voice known by one sentence says something, and less than one known by five, which may have begun with a loud "Hello?"', () => {
  expect([[-20], [-20, -20], [-20, -20, -20], [-20, -20, -20, -20], [-20, -20, -20, -20, -20]].map((theirs) => Math.round(nearer(-28, theirs) * 100) / 100)).toEqual([-0.72, -0.96, -1.08, -1.15, -1.2])
  expect(nearer(-42, [-22])).toBeCloseTo(-2.88)
  // Of two the louder is theirs: the other may be a colleague's who asked something from further off.
  expect([nearer(-24, [-42, -22]) > 0, nearer(-42, [-42, -22])]).toEqual([true, -3])
})

it('what else was heard lately says where they are: at home all may be for Chief, in a full office little is', () => {
  let at = 0
  const room = openRoom(() => at), leans = (): number => Math.round(room.lean() * 10) / 10
  expect(leans()).toBe(2)
  room.heard(6)
  expect(leans()).toBe(2)
  room.heard(-6)
  expect(leans()).toBe(1.3)
  room.heard(0)
  expect(room.lean()).toBeCloseTo(0.95, 1)
  for (let i = 0; i < 9; i++) room.heard(-Infinity)
  expect(leans()).toBe(-1.5)
  at = 10 * 60_000
  expect(leans()).toBe(2)
})

it('another Chief that was heard here stands here all day: this is no home, and no full office either once it is still', () => {
  let at = 0
  const room = openRoom(() => at)
  room.heardChief()
  expect([room.lean(), room.hasOthers(), room.hasChief()]).toEqual([0, true, true])
  for (let i = 0; i < 9; i++) room.heard(-Infinity)
  expect(room.lean()).toBe(-1.5)
  at = 60 * 60_000
  expect([room.lean(), room.hasOthers(), room.hasChief()]).toEqual([0, true, true])
  at = 8 * 60 * 60_000
  expect([room.lean(), room.hasOthers(), room.hasChief()]).toEqual([2, false, false])
})

it('one sentence that was more likely the room\'s says that somebody else is there, for as long', () => {
  let at = 0
  const room = openRoom(() => at)
  room.heard(2)
  expect(room.hasOthers()).toBe(false)
  room.heard(-1)
  expect(room.hasOthers()).toBe(true)
  at = 10 * 60_000
  expect(room.hasOthers()).toBe(false)
})

it('a room stays one of many when what was taken for somebody else\'s today turns out to be theirs', () => {
  let at = 0
  const room = openRoom(() => at), is = (one: string) => (words: string): boolean => words === one
  room.others('they moved the desk'); room.theirs(is('they moved the desk')); room.others('she is back on Thursday')
  expect(room.isOfMany()).toBe(false)
  room.others('the soup was too hot')
  expect(room.isOfMany()).toBe(true)
  at += 14 * 3_600_000
  room.theirs(is('make it blue')); expect(room.isOfMany()).toBe(true)
  room.others('make it blue'); room.theirs(is('make it blue')); expect(room.isOfMany()).toBe(true)
  for (let n = 0; n < 30; n++) room.others(`number ${n} is mine`)
  room.theirs((words) => words.endsWith('mine')); expect(room.isOfMany()).toBe(true)
  at += 8 * 86_400_000
  expect(room.isOfMany()).toBe(false)
})
it('and is none any more when the two that had made it so were theirs', () => {
  const room = openRoom(() => 0)
  room.others('they moved the desk'); room.others('she is back on Thursday')
  room.theirs((words) => words.startsWith('she'))
  expect(room.isOfMany()).toBe(false)
})

describe('in a talk', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, beta: Decision
  /** What the model says of whom words were for, what it was asked of, and what the talk's own model was. */
  let odds: number | undefined | (() => Promise<number | undefined>), overheard: Overheard[], asked: string[], voices: number
  let mind: string
  beforeEach(async () => {
    const book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    ;[site] = ['Site', 'Shelf'].map((name) => reader.add(name))
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    overheard = []
    asked = []
    voices = 0
    odds = -5
    mind = '<say>[calm] I see.</say>'
    const session: Session = { ask: async (text) => { asked.push(text); return { text: mind, tokens: 1 } }, close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async (what) => { overheard.push(what); return typeof odds === 'function' ? await odds() : odds } })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string, loud?: number): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: `v${++voices}`, text, ...(loud !== undefined && { loud }) } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  const puts = async (): Promise<void> => {
    beta = decisions.add({ isPrivate: false,
      kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, wait'],
      facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
    })
    talk.line({ touch: 'next', decision: beta.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it to the testers')))
  }

  it('says nothing to the room, and opens the microphone for no longer', async () => {
    await say('how is Site')
    const clips = devices.clips.length, models = asked.length
    for (const words of ['a ladder, no, the small one', 'somebody tried to call you', 'we sat there for an hour', 'is the lift still broken?']) expect(await say(words), words).toBe('')
    // Only what asks something is asked of the model beside that, and nobody hears its answer.
    expect([devices.clips.length, devices.missed, asked.length]).toEqual([clips, 4, models + 1])
    expect(overheard.map(({ heard }) => heard)).toHaveLength(4)
    // What was theirs to hear is before them still.
    expect(overheard.at(-1)!.past.map(({ heard }) => heard)).toEqual(['how is Site'])
  })
  it('tells the judge of a touch right behind it, and of none at the next sentence', async () => {
    odds = 3
    await say('how is Site'); await puts()
    for (const words of ['they sat there for a day', 'he left it by the door']) await say(words)
    expect(overheard.map(({ heard, isTouched }) => [heard, isTouched])).toEqual([['they sat there for a day', true], ['he left it by the door', undefined]])
  })
  it('answers what the model takes for its own', async () => {
    await say('how is Site')
    odds = 3
    expect(await say('we sat there for an hour')).toBe('I see.')
  })
  it('gives them the benefit of the doubt where nobody else was heard, and the room where it was', async () => {
    await say('how is Site')
    odds = -1.5
    expect(await say('we sat there for an hour')).toBe('I see.')
    odds = -5
    for (const words of ['a ladder, no, the small one', 'they were in there anyway', 'he left it by the door']) expect(await say(words), words).toBe('')
    odds = -1.5
    expect(await say('they sat there for a day')).toBe('')
    odds = 5
    expect(await say('we sat there for an hour')).toBe('I see.')
  })
  it('hears a question in the other language they speak, though nothing in it says that it is for Chief', async () => {
    await say('how is Site')
    odds = 3
    mind = '<say>[calm] Đến hết tháng ba.</say>'
    expect(await say('khi nào thì hợp đồng thuê kho hết hạn?')).toBe('Đến hết tháng ba.')
  })
  it('asks nobody of what code knows to be the room\'s, and remembers that it talks', async () => {
    await say('how is Site')
    odds = -1
    for (const words of ['Anna, dinner is ready', "I'll call you back in ten minutes, mum", 'anh Minh ơi xuống đây', "I'll call you back tonight, mum"]) expect(await say(words), words).toBe('')
    const asks = overheard.length
    expect(await say('they sat there for a day')).toBe('')
    expect([asks, overheard.length]).toEqual([0, 1])
  })
  it.each([[0, 'is heard at home'], [4, 'is not where a room talks']])('an ask that code knows, in another language than the talk had: with %i others heard it %s', async (others) => {
    await say('how is Site')
    odds = -6
    for (const words of ['a ladder, no, the small one', 'they were in there anyway', 'he left it by the door', 'we sat there for an hour'].slice(0, others)) expect(await say(words), words).toBe('')
    odds = -3.5
    expect(await say('có gì mới không') !== '').toBe(!others)
  })
  it('gives an answer to what it asked away for nothing less than a room that talks', async () => {
    await say('how is Site')
    await puts()
    odds = -3
    expect(await say("that's Tom's call")).toMatch(/Tom/)
    expect(devices.sends).toHaveLength(1)
  })
  it('asks nobody where the words make sure: the first after a tap, an agent, its name, an answer to what it asked', async () => {
    expect(await say('we sat there for an hour')).toBe('I see.')
    for (const words of ['how is Shelf doing', 'Chief, what do you think', 'what is going on', 'louder']) expect(await say(words), words).not.toBe('')
    await puts()
    expect(await say('yes, open it')).toMatch(/^Sent/)
    expect(overheard).toEqual([])
    expect(devices.sends).toHaveLength(1)
  })
  // "Close the window please, it's cold" has a word of "Keep it closed" in it. Code was sure of that, and asked them "Shall I tell Site: close
  // the window please, it's cold?".
  it.each(["open the window please, it's hot in here", 'could you wait for me downstairs', 'somebody left the door open again', 'there are no pens left'])('is asked where a word of an option is all there is, and leaves it to the room: "%s"', async (words) => {
    await say('how is Site')
    odds = -5
    for (const one of ['a ladder, no, the small one', 'they were in there anyway', 'he left it by the door']) await say(one)
    await puts()
    const n = overheard.length
    expect(await say(words)).toBe('')
    expect([overheard.length - n, devices.sends]).toEqual([1, []])
    // It is before them all the same, and goes with the name, as others are about (byName.ts).
    odds = 3
    expect(await say('yes, Site')).toBe('Sent to Site!')
  })
  it('asks nobody of an answer to its own beginning, of a word that stops it, and of a wait right after it sent something', async () => {
    odds = -6
    await say('how is Site')
    await puts()
    expect(await say('yes, open it')).toMatch(/^Sent/)
    // Chief listens for what comes, and the agent hears nothing of it.
    expect(await say('wait, no')).toBe('')
    expect(devices.sends).toHaveLength(1)
    expect(await say('what?')).not.toBe('')
    expect(await say('shut up')).toBe('Noted.')
    expect(overheard).toEqual([])
  })
  it('asks of what takes back what went whom it was for, and stops nobody for the room', async () => {
    odds = -6
    await say('how is Site')
    await puts()
    expect(await say('yes, open it')).toMatch(/^Sent/)
    expect(await say('cancel that')).toBe('')
    expect(overheard.map(({ heard }) => heard)).toEqual(['cancel that'])
    expect(devices.sends).toHaveLength(1)
  })
  it('a yes, and a long answer in another language, are heard right after the room was', async () => {
    await say('how is Site')
    await puts()
    odds = -6
    expect(await say('they left it by the door')).toBe('')
    expect(await say('có')).not.toBe('')
    expect(devices.sends).toHaveLength(1)
  })
  it('sends nothing and settles nothing for what the room said, whatever order it sounds like', async () => {
    await say('how is Site')
    await puts()
    expect(await say('put it on the table over there')).toBe('')
    expect(await say('the ones on the left')).toBe('')
    expect([devices.sends, decisions.get(beta.id)?.how]).toEqual([[], undefined])
    // And its question stands.
    odds = 3
    expect(await say('yes, Site')).toBe('Sent to Site!')
  })
  it('knows a call beside the Pro though Chief has just asked something', async () => {
    await say('how is Site')
    await puts()
    expect(await say('dạ đúng rồi anh, cái xe đó bên em giao chiều nay, anh cho em xin địa chỉ nhà với số điện thoại để em nhắn cho tài xế nha')).toBe('')
    expect([asked.filter((text) => text.includes('tài xế')), devices.sends]).toEqual([[], []])
  })
  it('hears a long answer of theirs in another language than the talk had', async () => {
    await say('how is Site')
    await puts()
    odds = 4
    mind = '<say>[calm] Đợi đến thứ hai à?</say>'
    expect(await say('khoan đã em ơi, chị thấy mấy cái hình trên đó chưa đẹp lắm, để thứ hai chị coi lại với mọi người rồi chị nói em biết nha')).toBe('Đợi đến thứ hai à?')
    expect(devices.sends).toEqual([])
  })
  it('hears a voice from across the room as that, and theirs beside the Pro', async () => {
    for (const words of ['how is Site', 'how is Shelf', 'what is going on', 'how is Site', 'how is Shelf']) await say(words, -20)
    odds = -1
    expect(await say('they sat there for a day', -19)).toBe('I see.')
    expect(await say('we sat there for an hour', -34)).toBe('')
  })
  it('goes by code alone where the model tells nothing', async () => {
    await say('how is Site')
    odds = undefined
    expect(await say('we sat there for an hour')).toBe('I see.')
    expect(await say('is the lift still broken?')).toBe('I see.')
  })
  it('drops the question about words they went on from', async () => {
    await say('how is Site')
    let tell = (_: number): void => {}
    odds = () => new Promise((done) => { tell = done })
    talk.line({ heard: { id: 'half', text: 'we sat there for an hour' } })
    await devices.until(() => overheard.length === 1)
    odds = 3
    const says = say('and how is Shelf')
    tell(3)
    await says
    expect(asked.filter((text) => text.includes('for an hour'))).toHaveLength(0)
  })
})
