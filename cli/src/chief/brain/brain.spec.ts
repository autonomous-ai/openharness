// The brain on one of the person's computers: whether it thinks there, and what it makes of what another one wrote. Its
// sessions are by hand here; what they are and do has specs of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'
import { Book } from '../shared/book.js'
import { sawOf } from '../shared/saw.js'
import type { Brain, ChiefAgent, DecideAccess } from '../types.js'
import { openBrain } from './brain.js'
import { untilFree } from './reason.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** Each session that is open, by its name. */
const { sessions, opened } = vi.hoisted(() => ({ sessions: [] as string[], opened: [] as string[] }))
const engine = vi.hoisted(() => ({ start: vi.fn(), close: vi.fn(), file: () => 'own', status: () => 'ready', ready: Promise.resolve() }))
vi.mock('../engine.js', () => ({ openEngine: () => engine }))
// This computer's own microphone tells nothing here.
vi.mock('./microphone.js', async (real) => ({ ...await real<object>(), isMicHeld: async () => false, watchMic: () => () => {} }))
/** What Think was opened with last. */
let opens: Parameters<typeof import('./think.js').openThink>[0]
vi.mock('./think.js', async (original) => {
  const real = await original<typeof import('./think.js')>()
  return { ...real, openThink: (options: typeof opens) => { opens = options; return real.openThink(options) } }
})
vi.mock('./session.js', async (original) => ({
  ...await original<typeof import('./session.js')>(),
  openSession: ({ name }: { name: string }) => {
    sessions.push(name)
    opened.push(name)
    return { ask: async () => ({ text: 'ok', tokens: 1 }), close: async () => { sessions.splice(sessions.indexOf(name), 1) } }
  },
}))

const model = { baseUrl: 'http://127.0.0.1:1', keyHelper: 'k', model: 'm', key: async () => 'k' }
const START = Date.parse('2026-12-29T03:00:00Z')
let at: string, reader: FakeReader, devices: FakeDevices, brain: Brain, site: ChiefAgent, logged: string[]
let wrote: Array<string | undefined>
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(async () => {
  engine.start.mockClear()
  engine.close.mockClear()
  vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  sessions.length = opened.length = 0
  at = folder()
  reader = new FakeReader()
  site = reader.add('Site')
  devices = new FakeDevices()
  wrote = []
  devices.wrote = (to?: string) => { wrote.push(to) }
  logged = []
  brain = await openBrain({ book: new Book(at), reader, devices, model, log: (line) => logged.push(line) })
})
afterEach(async () => { await brain.close(); vi.useRealTimers() })

it('only a Pro here starts the installer, even asleep; a listener never does', async () => {
  brain.line({ plugged: false })
  brain.line({ pro: false, quiet: false })
  brain.line({ thinks: true })
  await pass(30_000)
  expect(engine.start).not.toHaveBeenCalled()
  brain.line({ localPro: true })
  expect(engine.start).toHaveBeenCalledOnce()
  await pass(0)
  expect(devices.clips).toEqual([])
  await brain.close()
  expect(engine.close).toHaveBeenCalledOnce()
})

// The computer whose Chief opened last thinks for all of them, also with the Pro at another: without its program nobody would.
it.each([['told first that it thinks', [{ thinks: true }, { plugged: true }]], ['told first of the Pro', [{ plugged: true }, { thinks: true }]]] as const)('the one that thinks for a Pro at another computer has the program too, %s', (_, lines) => {
  for (const line of lines) brain.line(line)
  expect(engine.start).toHaveBeenCalled()
})

it('where another thinks, a Pro at that other starts nothing here', () => {
  brain.line({ plugged: true })
  brain.line({ thinks: false })
  expect(engine.start).not.toHaveBeenCalled()
})

it('an awake local Pro starts the installer too, before the account’s presence is known', () => {
  brain.line({ pro: true, quiet: true })
  expect(engine.start).toHaveBeenCalledOnce()
})

/** What another computer wrote is put in this one's files, and Chief is told so. */
const there = async (write: (book: Book) => void, on: string | Book = 'bbbbbbbb'): Promise<void> => {
  const other = typeof on === 'string' ? new Book(folder(on)) : on, here = new Book(at)
  write(other)
  other.readOn(); here.readOn()
  const base = here.have()
  here.take(other.after(base, 1e6).lines, base)
  brain.line({ shared: true })
  await pass(0)
}

it.each([[], [{ history: false }]])('somebody new has their old sessions read and what they decided learned from, by itself: settings %j', async (...settings) => {
  await brain.close()
  const book = new Book(at), past = vi.fn(async () => { await new Promise((done) => setTimeout(done, 5_000)); return { answers: [], more: false } }), sent: Array<{ what: string; calls: number }> = []
  // A line of a switch that there is no more says nothing.
  for (const one of settings) book.write('settings', one)
  for (let n = 0; n < 120; n++) {
    const t = new Date(START - (n + 1) * 60 * 60_000).toISOString()
    book.write('decisions', { id: `d${n}`, t, called: t, kind: 'design', agent: site.id, machine: 'm1', message: n + 1, question: `Topics or dates, on page ${n}?`, options: ['Topics', 'Dates'], facts: [], spoken: 'Topics or dates?', pick: 0, why: '', call: 1, words: 'Dates', how: 'typed', by: 'm' })
  }
  const decide: DecideAccess = async (what, body) => {
    sent.push({ what, calls: body ? (JSON.parse(gunzipSync(body as Buffer).toString('utf8')) as { calls: unknown[] }).calls.length : 0 })
    return { ready: false, learning: what === 'calls' }
  }
  vi.stubGlobal('fetch', async () => Response.json({ content: [] }))
  try {
    brain = await openBrain({ book: new Book(at), reader: Object.assign(reader, { past }), devices, model: { ...model, decide }, log: () => {} })
    brain.line({ thinks: true })
    for (let n = 0; n < 300 && !sent.some(({ what }) => what === 'calls'); n++) {
      await pass(1_000)
      // What it sends is read from the disk and packed, in the computer's own time.
      await new Promise((done) => setImmediate(done))
    }
    expect(past).toHaveBeenCalled()
    expect(sent.find(({ what }) => what === 'calls')).toEqual({ what: 'calls', calls: 120 })
  } finally { vi.unstubAllGlobals() }
})

it('their own model is asked with what was read out of old sessions, as with what they told Chief', async () => {
  await brain.close()
  const book = new Book(at), texts: string[] = []
  const asked = { kind: 'design' as const, agent: site.id, machine: 'm1', message: 7, options: ['Topics', 'Dates'], facts: [], spoken: 'Topics or dates?', pick: 0, why: '', by: 'm' }
  const said = (id: string, hours: number, question: string, more: object = {}): object => { const t = new Date(START - hours * 60 * 60_000).toISOString(); return { ...asked, id, t, called: t, question, call: 1, words: 'dates', how: 'typed', ...more } }
  book.write('decisions', said('p3-0123456789-0', 900, 'The old poster?', { imported: true, message: 0 }) as never)
  book.write('decisions', said('d1-aaa', 30, 'The new poster?') as never)
  const decide: DecideAccess = async (what, body) => { if (what === 'pick') texts.push(...(body as { asked: Array<Array<{ content: string }>> }).asked.map((order) => order.at(-1)!.content)); return {} }
  brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, decide }, log: () => {} })
  reader.write(site, 'person', 'No new poster before the weekend.')
  brain.line({ thinks: true })
  await pass(0)
  for (let n = 0; n < 20; n++) await new Promise((go) => { setImmediate(go) })
  await opens.own!({ ...asked, id: 'd2-aaa', t: new Date(START + 60_000).toISOString(), question: 'And the poster on the door?' }, opens.decisions.all(), new AbortController().signal)
  expect(texts).toHaveLength(3)
  for (const text of texts) expect(text).toMatch(/^What they chose before:\n\n- The old poster\? They took: Dates\. "dates"\n- The new poster\? They took: Dates\. "dates"\n\nWhat they wrote last to their agents, the newest last:\n\n- To Site: "No new poster before the weekend\."\n\nWhat they are asked now:/)
})

describe('who thinks', () => {
  it('is said by the devices: it opens that session then, and closes it when another computer\'s Chief thinks', async () => {
    expect(sessions).toEqual(['talk'])
    brain.line({ thinks: true, from: '2026-12-29T02:00:00.000Z' })
    brain.line({ thinks: true })
    await pass(0)
    expect(sessions).toEqual(['talk', 'think'])
    brain.line({ thinks: false })
    await pass(0)
    expect(sessions).toEqual(['talk'])
    // Told both in one breath, it ends as it was told last.
    brain.line({ thinks: true }); brain.line({ thinks: false }); brain.line({ thinks: true })
    await pass(0)
    expect(sessions).toEqual(['talk', 'think'])
    // Closing is no other computer's turn: it read as if one had taken over.
    logged.length = 0
    await brain.close()
    expect(sessions).toEqual([])
    expect(logged.filter((line) => line.startsWith('think:'))).toEqual([])
  })

  it('is this one, when the devices say nothing', async () => {
    await pass(29_000)
    expect(sessions).toEqual(['talk'])
    await pass(2_000)
    expect(sessions).toEqual(['talk', 'think'])
  })

  it('writes down what became of a decision; one that rests has it on no light, and writes nothing', async () => {
    const message = reader.write(site, 'agent', 'Open it?')
    const decision = { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'ship', agent: site.id, machine: 'm1', message: 7, saw: sawOf(message), question: 'Open it?', options: ['Yes', 'No'], facts: [], spoken: 'Open it?', pick: 0, why: 'x', by: 'm' }
    await there((book) => { book.write('decisions', decision) })
    expect(devices.lights.at(-1)).toBe(1)
    reader.write(site, 'person', 'Yes')
    await pass(0)
    expect(devices.lights.at(-1)).toBe(0)
    expect(wrote).toEqual([])
    brain.line({ thinks: true })
    await pass(200)
    const lines: unknown[] = []
    new Book(at).news('decisions', (line) => lines.push([line.on, line.how]))
    expect(lines).toEqual([['bbbbbbbb', undefined], ['aaaaaaaa', 'typed']])
  })
})

describe('they ask for an idea at a computer that does not think', () => {
  const rounds = (): number => opened.filter((name) => name === 'ideas').length
  /** As another Chief keeps it with the talk, where it had none. */
  const wished = (on?: string): Promise<void> => there((book) => { book.write('talk', { t: new Date().toISOString(), heard: 'Any ideas?', said: 'Nothing good enough yet.', wished: true }) }, on)
  // As much as a day of work leaves behind.
  beforeEach(() => { for (let i = 0; i < 40; i++) reader.write(site, 'person', `Please make the ${i}th part of the shop as good as the first one, ${'and tell me what the people who buy there get out of it, '.repeat(3)}`); brain.line({ plugged: true }) })

  it('the one that thinks begins as a Pro is plugged in somewhere, where there was none', async () => {
    brain.line({ plugged: false })
    brain.line({ thinks: true })
    await pass(0)
    await wished()
    await pass(1_000)
    expect(rounds()).toBe(0)
    brain.line({ plugged: true })
    await vi.waitFor(() => expect(rounds()).toBe(1))
  })

  it('the one that thinks begins at once', async () => {
    brain.line({ thinks: true })
    await pass(0)
    await wished()
    await vi.waitFor(() => expect(rounds()).toBe(1))
  })

  it('and where it may not think again yet, it does as soon as it may: that is when they were told', async () => {
    brain.line({ thinks: true })
    await pass(2 * 60_000)
    await wished()
    await vi.waitFor(() => expect(rounds()).toBe(1))
    // That one had no answer, so the next is after half an hour: not at the next look, which is three minutes later.
    await pass(5 * 60_000)
    await wished('cccccccc')
    await pass(24 * 60_000)
    expect(rounds()).toBe(1)
    await pass(60_000 + 5_000)
    await vi.waitFor(() => expect(rounds()).toBe(2))
  })

  it('and one that comes to think only after that begins with it', async () => {
    brain.line({ thinks: false })
    await wished()
    expect(rounds()).toBe(0)
    reader.is = { there: false, lastWord: new Date(START - 5 * 60 * 60_000).toISOString() } as typeof reader.is
    brain.line({ thinks: true })
    await pass(5 * 60_000)
    await vi.waitFor(() => expect(rounds()).toBe(1))
  })
})

describe('a talk that is on at another computer', () => {
  it('has looks give way here until it is over, also when this Chief ends first', async () => {
    expect(untilFree()).toBeUndefined()
    brain.line({ talks: true })
    let isFree = false
    void untilFree()!.then(() => { isFree = true })
    await pass(0)
    expect(isFree).toBe(false)
    // Said again, as after the devices started again, it is held once.
    brain.line({ talks: true })
    brain.line({ talks: false })
    await pass(0)
    expect([isFree, untilFree()]).toEqual([true, undefined])
    brain.line({ talks: true })
    await brain.close()
    expect(untilFree()).toBeUndefined()
  })
})

// One waited 412 s for the end of a talk, though the talk was on another model than the looks (2026-12-31).
describe('a question that comes while they talk', () => {
  const looksWith = async (minds: object, on: object): Promise<string[]> => {
    await brain.close()
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
      if (body.includes('The message to judge is')) asked.push(new URL(url).port)
      return new Response(JSON.stringify({ content: [{ type: 'text', text: '{}' }] }))
    })
    brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, ...minds }, log: () => {} })
    brain.line({ thinks: true })
    await pass(1_000)
    brain.line({ pro: true, quiet: false })
    brain.line(on as Parameters<Brain['line']>[0])
    await pass(1_000)
    reader.write(site, 'agent', 'The pages are drawn. Topics or dates first?', { state: 'idle' })
    await pass(5_000)
    return asked
  }
  const apart = { minds: { talk: { baseUrl: 'http://127.0.0.1:3', model: 'other', isOurs: true } } }
  it.each([['here', { speaking: true }], ['at another computer', { talks: true }]])('is looked at meanwhile, with a talk %s on a model of its own', async (_, on) => {
    expect((await looksWith(apart, on)).slice(0, 2)).toEqual(['1', '1'])
  })
  it.each([['here', { speaking: true }], ['at another computer', { talks: true }]])('and waits where they talk %s with that same model', async (_, on) => {
    expect(await looksWith({}, on)).toEqual([])
  })
})

describe('what another computer wrote', () => {
  it('waits here before this one has read what it is about, while the Chief that thinks is there; one that thinks has read it first', async () => {
    const at = new Date(START).toISOString()
    const decision = { t: at, kind: 'ship', machine: 'm1', message: 7, saw: sawOf({ at, text: 'Open it?' }), question: 'Open it?', options: ['Yes', 'No'], facts: [], spoken: 'Open it?', pick: 0, why: 'x', by: 'm' }
    await there((book) => {
      book.write('decisions', { ...decision, id: 'd1-bbb', agent: site.id })
      // Of an agent that is not on this one's list yet.
      book.write('decisions', { ...decision, id: 'd2-bbb', agent: 'new-one' })
    })
    expect(devices.lights.at(-1)).toBe(0)
    brain.line({ thinks: false })
    await pass(0)
    expect(devices.lights.at(-1)).toBe(2)
    brain.line({ thinks: true })
    await pass(0)
    expect(devices.lights.at(-1)).toBe(0)
    reader.write(site, 'agent', 'Open it?')
    await pass(1_000)
    expect(devices.lights.at(-1)).toBe(1)
  })

  it('is so here at once, and one that is answered there waits here no more', async () => {
    const message = reader.write(site, 'agent', 'Open it?')
    const decision = { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'ship', agent: site.id, machine: 'm1', message: 7, saw: sawOf(message), question: 'Open it?', options: ['Yes', 'No'], facts: [], spoken: 'Open it now?', pick: 0, why: 'x', by: 'm' }
    await there((book) => { book.write('decisions', decision) })
    brain.line({ touch: 'next', decision: 'd1-bbb' })
    expect((await devices.says()).text).toBe('Open it now?')
    brain.line({ taken: 'd1-bbb' })
    expect(devices.lights.at(-1)).toBe(0)
  })
  it('is green on LIVE as it is on the list, and not with the next word of some agent', async () => {
    const message = reader.write(site, 'agent', 'Open it?')
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'ship', agent: site.id, machine: 'm1', message: 1, saw: sawOf(message), question: 'Open it?', options: ['Yes', 'No'], facts: [], spoken: 'Open it now?', pick: 0, why: 'x', by: 'm' }) })
    expect([devices.lights.at(-1), devices.green.at(-1)]).toEqual([1, [site.id]])
  })
})

describe('how Chief goes about them, and what it would choose', () => {
  const decision = (agent = site) => ({ id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'ship', agent: agent.id, machine: 'm1', message: 7, saw: sawOf(reader.write(agent, 'agent', 'Open it?')), question: 'Open it?', options: ['Yes, open it', 'No, wait'], facts: [], spoken: 'Open it now?', pick: 0, why: 'x', by: 'm' })
  it('stands with the list from the first: advice, until they went to another, here or at another computer', async () => {
    expect([devices.rows, devices.modes]).toEqual([[[]], ['advice']])
    brain.line({ mode: 'ask' })
    brain.line({ mode: 'ask' })
    expect(devices.modes).toEqual(['advice', 'ask'])
    vi.setSystemTime(START + 5_000)
    await there((book) => { book.write('settings', { mode: 'auto' }) })
    expect(devices.modes).toEqual(['advice', 'ask', 'auto'])
    // Nothing is said to a tap: the Pro shows the word itself.
    expect(devices.clips).toEqual([])
  })
  // Nine of the twenty that Chief brought showed "Private" on the Pro and nothing else, and each was plain work (2026-12-31).
  it.each([
    ['Refund for Mary', 'Pay Mary the 340 dollars back?', ['Yes, pay it', 'No, wait'], ['Pay it', 'Wait']],
    ['Lương của Hà', 'Tăng lương cho Hà lên 45 triệu nhé?', ['Ừ, tăng', 'Giữ như cũ'], ['Tăng', 'Giữ như cũ']],
    ['Password field', 'Show the password as dots, or as stars?', ['Dots', 'Stars'], ['Dots', 'Stars']],
  ])('with others about, money, a person or a password: the row has its topic and what Chief would do, "%s"', async (topic, question, options, ways) => {
    // Others were heard beside this computer's own Pro.
    new Book(at).write('talk', { t: new Date(START).toISOString(), heard: '', said: '', over: true, many: true })
    await there((book) => { book.write('decisions', { ...decision(), topic, question, spoken: question, options }) })
    await pass(20_100)
    for (const mode of ['auto', 'advice'] as const) {
      brain.line({ mode })
      expect(devices.rows.at(-1)).toEqual([{ id: 'd1-bbb', topic, agent: 'Site', icon: 'ship', since: START / 1_000, options: ways, pick: ways[0] }])
    }
  })
  it('its choice is on the row as soon as it is there, and gone with the question alone', async () => {
    const d = decision(), other = new Book(folder('bbbbbbbb'))
    await there((book) => { book.write('decisions', d) }, other)
    expect(devices.rows.at(-1)).toEqual([expect.not.objectContaining({ pick: expect.anything() })])
    await there((book) => { book.write('decisions', { ...d, pick: 1, by: 'own', sure: 0.9 }) }, other)
    expect(devices.rows.at(-1)).toEqual([expect.objectContaining({ id: d.id, pick: 'Wait', options: ['Open it', 'Wait'] })])
    brain.line({ mode: 'ask' })
    expect(devices.rows.at(-1)).toEqual([expect.not.objectContaining({ pick: expect.anything() })])
    // One that nobody gave a pick of theirs for has the look's a little later.
    brain.line({ mode: 'advice' })
    await there((book) => { book.write('decisions', { ...decision(reader.add('Docs')), id: 'd2-bbb', options: ['Close it', 'Leave it'] }) }, other)
    expect(devices.rows.at(-1)!.find((row) => row.id === 'd2-bbb')).not.toHaveProperty('pick')
    // At once, and not as the list is looked at again.
    await pass(20_100)
    expect(devices.rows.at(-1)!.find((row) => row.id === 'd2-bbb')).toMatchObject({ pick: 'Close it' })
  })
})

describe('the small questions of a talk', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('whom words were for and what they answer are asked of the talk\'s own model, and nothing of the talk of Chief\'s', async () => {
    await brain.close()
    const asked: Array<{ url: string; model: string; what: string }> = []
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
      const { model: name, messages } = JSON.parse(body) as { model: string; messages: Array<{ content: string }> }, text = messages.at(-1)!.content
      asked.push({ url: String(url), model: name, what: text.includes('Heard now: ') ? 'whom' : text.includes('own, later, over, else') ? 'reads' : /to be told that now\?$/.test(text) ? 'settled' : 'else' })
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'chief', logprob: -0.01 }] }] } }] }))
    })
    brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, minds: { word: { baseUrl: 'http://127.0.0.1:2', model: 'words' } } }, log: () => {} })
    const message = reader.write(site, 'agent', 'Print the new menu tomorrow?')
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'design', agent: site.id, machine: 'm1', message: message.n, saw: sawOf(message), question: 'Print the new menu tomorrow?', options: ['Yes, print it', 'No, wait with it'], facts: [], spoken: 'The new menu is done. Print it tomorrow?', pick: 0, why: 'x', by: 'm' }) })
    brain.line({ pro: true, quiet: false })
    brain.line({ touch: 'next', decision: 'd1-bbb' })
    await pass(500)
    for (const [i, text] of ['the painters would want to see it first', 'that will be a cold one then', 'maybe it was the other door after all'].entries()) { brain.line({ heard: { id: `v${i}`, text } }); await pass(3_000) }
    expect(new Set(asked.map(({ what }) => what))).toEqual(new Set(['whom', 'reads', 'settled']))
    expect(asked.filter(({ url, model: name }) => !url.startsWith('http://127.0.0.1:2/') || name !== 'words')).toEqual([])
  })
  // While they talk no look begins. What came of their order, and "Is the demo ready?", stood in that line too: its sentence was given up after 20 s, each time (2027-01-01).
  it.each([['what came of their order', undefined], ['how something stands that they ask about', 'Is the demo page ready?']])('%s is asked of the model while they talk', async (_, question) => {
    await brain.close()
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
      if (String(url).endsWith('/v1/messages')) { asked.push((JSON.parse(body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content); return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"done":"yes","said":"the demo page is up"}' }] })) }
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'chief', logprob: -0.01 }] }] } }] }))
    })
    const words = 'put up the demo page'
    if (!question) new Book(at).write('talk', { t: new Date(Date.now() - 1_000).toISOString(), heard: `tell Site to ${words}`, said: `Told Site: ${words}.`, sent: [{ agent: site.id, ok: true, text: words }] })
    reader.write(site, 'person', words, { state: 'working' })
    if (question) reader.write(site, 'agent', 'The demo page is up now.', { state: 'idle' })
    brain = await openBrain({ book: new Book(at), reader, devices, model, log: () => {} })
    brain.line({ pro: true, quiet: false })
    brain.line({ touch: 'talk' })
    brain.line({ heard: { id: 'v1', text: question ?? 'hello there' } })
    await pass(3_000)
    if (!question) reader.write(site, 'agent', 'The demo page is up now.', { state: 'idle' })
    await pass(7_000)
    expect(asked.filter((text) => text.includes('It wrote since:') && text.includes('The demo page is up now.'))).toHaveLength(1)
  })
  // For a minute or two nobody answered them, and orders were not sent (2026-12-31).
  it("where the talk's own model says nothing to them, Chief's is asked the same", async () => {
    await brain.close()
    const asked: Array<{ url: string; model: string }> = []
    vi.stubGlobal('fetch', async (url: string, { body, signal }: { body: string; signal: AbortSignal }) => {
      asked.push({ url: String(url), model: (JSON.parse(body) as { model: string }).model })
      if (url.startsWith('http://127.0.0.1:2/')) return await new Promise((_, failed) => { signal.addEventListener('abort', () => failed(signal.reason)) })
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'chief', logprob: -0.01 }] }] } }] }))
    })
    brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, minds: { word: { baseUrl: 'http://127.0.0.1:2', model: 'words' } } }, log: () => {} })
    brain.line({ pro: true, quiet: false })
    brain.line({ heard: { id: 'v1', text: 'the painters would want to see it first' } })
    await pass(3_000)
    expect(new Set(asked.map(({ url, model: name }) => `${url} ${name}`))).toEqual(new Set(['http://127.0.0.1:2/v1/chat/completions words', `${model.baseUrl}/v1/chat/completions ${model.model}`]))
  })
  // Whom words were for needs its odds, which a model of theirs has none of: that is asked of nobody.
  it('on a model of theirs for the talk they are asked of that one, and none of Chief\'s', async () => {
    await brain.close()
    const asked: Array<{ url: string; text: string }> = []
    vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
      asked.push({ url: String(url), text: (JSON.parse(body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content })
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'through' }] }))
    })
    brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, minds: { talk: { baseUrl: 'http://127.0.0.1:3', model: 'theirs', keyHelper: 'y', key: async () => 'theirs', isTheirs: true } } }, log: () => {} })
    brain.line({ pro: true, quiet: false })
    brain.line({ touch: 'talk' })
    for (const [i, text] of ['the painters would want to see it first', 'that will be a cold one then'].entries()) { brain.line({ perhaps: { id: `v${i}`, text } }); await pass(600); brain.line({ heard: { id: `v${i}`, text } }); await pass(3_000) }
    const small = asked.filter(({ text }) => /Heard now: |own, later, over, else|since they began: |^The agents: /.test(text))
    expect(small.length).toBeGreaterThan(0)
    expect(small.filter(({ url, text }) => !url.startsWith('http://127.0.0.1:3/') || !/since they began: |^The agents: /.test(text))).toEqual([])
  })
})

describe('in Auto', () => {
  const page = () => ({ id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'design', agent: site.id, machine: 'm1', message: 7, saw: sawOf(reader.write(site, 'agent', 'Topics or dates?')), question: 'Topics or dates?', options: ['Topics', 'Dates'], facts: [], spoken: 'Topics, or dates?', pick: 0, why: '', by: 'own', sure: 0.55, proposed: 0 })
  /** The model's one word on whether it is a small thing (decide/final.ts), whether it can be taken back, and whether something protects less after it (effect.ts). None: no answer. */
  let word: string, effect: string | undefined, guard: string | undefined
  beforeEach(() => {
    ;[word, effect, guard] = ['free', 'undo', 'plain']
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const [is, other] = body.includes('Write one word: free or ask.') ? [word, 'none'] : body.includes('Write one word: never or undo.') ? [effect, effect === 'undo' ? 'never' : 'undo'] : body.includes('Write one word: loosens, blind or plain.') ? [guard, 'none'] : []
      if (!is) throw new Error('unreachable')
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: is, logprob: -0.001 }, { token: other, logprob: -9 }] }] } }] }))
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  // A bare yes of their own to such a thing is read back to them first (deliver.ts): with no yes at all it never goes.
  it.each<[string, () => void]>([
    ['cannot be taken back', () => { effect = 'never' }], ['leaves something protected less', () => { guard = 'loosens' }], ['its agent cannot see itself', () => { guard = 'blind' }],
    ['nobody could say in time whether it can be taken back', () => { effect = undefined }], ['nobody could say in time whether something protects less', () => { guard = undefined }],
  ])('what would be read back to them at a yes of their own waits for them, small or not: %s', async (_, is) => {
    is()
    brain.line({ thinks: true })
    await pass(0)
    brain.line({ mode: 'auto' })
    await there((book) => { book.write('decisions', page()) })
    await pass(40_000)
    expect([devices.sends, devices.lights.at(-1)]).toEqual([[], 1])
  })
  it('what the model does not call a small thing waits for them, and is on the light', async () => {
    word = 'ask'
    brain.line({ thinks: true })
    await pass(0)
    brain.line({ mode: 'auto' })
    await there((book) => { book.write('decisions', page()) })
    await pass(40_000)
    expect([devices.sends, devices.lights.at(-1)]).toEqual([[], 1])
  })
  it('the Chief that thinks answers for them, and neither the light nor a word is of it', async () => {
    brain.line({ thinks: true })
    await pass(0)
    brain.line({ mode: 'auto' })
    await there((book) => { book.write('decisions', page()) })
    await pass(40_000)
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Topics\n\nMy answer to "Topics, or dates?", given for me by Chief.' }])
    expect([devices.lights.at(-1), devices.clips]).toEqual([0, []])
  })
  it('what the agent asks that they are talking with themselves is theirs, until they write to another', async () => {
    brain.line({ thinks: true })
    await pass(0)
    brain.line({ mode: 'auto' })
    const docs = reader.add('Docs'), t = new Date(START).toISOString()
    reader.is = { there: true, since: new Date(START - 60_000).toISOString(), lastWord: t }
    reader.write(site, 'person', 'Go on with the page.')
    await there((book) => { book.write('decisions', page()) })
    await pass(60_000)
    expect([devices.sends, devices.lights.at(-1)]).toEqual([[], 1])
    reader.write(docs, 'person', 'And you with the text.')
    await pass(31_000)
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Topics\n\nMy answer to "Topics, or dates?", given for me by Chief.' }])
  })
  it('one that rests leaves it to the other, and in Advice nobody does', async () => {
    brain.line({ mode: 'auto' })
    await there((book) => { book.write('decisions', page()) })
    await pass(25_000)
    expect(devices.sends).toEqual([])
    brain.line({ mode: 'advice' })
    brain.line({ thinks: true })
    await pass(60_000)
    expect(devices.sends).toEqual([])
    // As soon as they go there it is answered.
    brain.line({ mode: 'auto' })
    await pass(5_000)
    expect(devices.sends).toHaveLength(1)
  })
})

// A timer does not count the time that a Mac sleeps: what they had put off came as late as it had slept, unless something else woke Chief (chiefReaches, 2026-12-30).
describe('though this Mac slept in between', () => {
  const asks = (): string[] => devices.clips.map(({ text }) => text).filter((text) => /(?:minute|time|the question)\?|Blue|One thing needs you/.test(text)), t = new Date(START).toISOString()
  const over = (): void => { const clip = devices.clips.at(-1); if (clip) brain.line({ said: { id: clip.id, ok: true } }); brain.line({ over: 'silence' }) }
  /** Chief has said who it is, and one of another computer's is there. */
  const waits = async (more: Record<string, unknown> = {}): Promise<void> => {
    brain.line({ pro: true, quiet: false }); brain.line({ locked: false }); brain.line({ screen: 'light' })
    await pass(5 * 60_000); over(); await pass(5 * 60_000); over()
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t, kind: 'design', agent: site.id, machine: 'm1', message: 7, saw: sawOf(reader.write(site, 'agent', 'Blue or red?')), question: 'Blue or red?', options: ['Blue', 'Red'], facts: [], spoken: 'Blue, or red?', pick: 0, why: 'x', by: 'm', ...more }) })
  }
  it('what they put off comes in time', async () => {
    await waits({ how: 'later', called: t, until: new Date(START + 2 * 60 * 60_000).toISOString() })
    await pass(2 * 60_000)
    expect(asks()).toEqual([])
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000)
    await pass(5 * 60_000)
    expect(asks()).toHaveLength(1)
  })
  it('and so does what they had said "not now" to', async () => {
    await waits()
    await pass(5 * 60_000)
    expect(asks()).toHaveLength(1)
    brain.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); brain.line({ heard: { id: 'n1', text: 'Not now.' } })
    await pass(1_000); over()
    await pass(5 * 60_000)
    expect(asks()).toHaveLength(1)
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000)
    await pass(5 * 60_000)
    expect(asks()).toHaveLength(2)
  })
})

// Told only when it was asked: what waits where Chief can't answer it counted as news, which wait ten minutes behind the last talk Chief began (2026-12-31).
describe('an agent that waits for them at its own screen is told of by itself', () => {
  const over = (): void => { const clip = devices.clips.at(-1); if (clip) brain.line({ said: { id: clip.id, ok: true } }); brain.line({ over: 'silence' }) }
  const asking = (id: string) => ({ state: 'asking' as const, question: { id, text: 'It waits for leave to run a command.', options: [], isLeave: true as const } })
  it.each([['in another app', 'iTerm', /Docs in iTerm needs you/], ['in Harness', undefined, /Docs/]] as const)('%s, also where Chief had just begun a talk of something else', async (_, app, its) => {
    brain.line({ pro: true, quiet: false }); brain.line({ locked: false }); brain.line({ screen: 'light' })
    const docs = reader.add('Docs', app && { app }), of = (from: number): string[] => devices.clips.slice(from).map(({ text }) => text)
    await pass(5 * 60_000); over(); await pass(11 * 60_000); over()
    const before = devices.clips.length
    reader.write(site, 'agent', 'I lay the tables now.', asking('p1'))
    for (let i = 0; i < 18 && devices.clips.length === before; i++) await pass(10_000)
    expect(of(before).join(' ')).toMatch(/Site|One thing needs you/)
    over()
    // They answer that one, and the next waits.
    reader.change(site, { state: 'working', question: undefined })
    const then = devices.clips.length
    reader.write(docs, 'agent', 'I bind the guide now.', asking('p2'))
    await pass(4 * 60_000)
    expect(of(then).join(' ')).toMatch(its)
    over()
    const told = devices.clips.length
    await pass(3 * 60 * 60_000)
    expect(of(told).join(' ')).not.toMatch(/Docs/)
  })
})

describe('LIVE, where they talk with an agent themselves', () => {
  it('the line has it, in a voice of its own, and Chief begins nothing meanwhile', async () => {
    brain.line({ pro: true, quiet: false }); brain.line({ locked: false }); brain.line({ screen: 'live' })
    brain.line({ touch: 'talk', to: site.id })
    brain.line({ heard: { id: 'n1', text: 'Is the page ready?', to: site.id } })
    await pass(10)
    expect(devices.sends).toEqual([{ agentId: site.id, text: 'Is the page ready?' }])
    brain.line({ over: 'tap' })
    reader.write(site, 'person', 'Is the page ready?')
    reader.write(site, 'agent', 'It is ready.')
    await pass(10)
    // Nothing speaks there by itself: its tile is green, and says it with a press.
    expect([devices.clips, devices.green.at(-1)]).toEqual([[], [site.id]])
    brain.line({ touch: 'next', to: site.id })
    await pass(10)
    expect(devices.clips).toEqual([expect.objectContaining({ text: 'It is ready.', to: site.id, voice: expect.any(String) })])
    brain.line({ said: { id: devices.clips[0]!.id, ok: true } }); brain.line({ over: 'silence' })
    // Something waits for them: it is on DECISIONS, and Chief says no word of it here.
    const shop = reader.add('Shop')
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'design', agent: shop.id, machine: 'm1', message: 7, saw: sawOf(reader.write(shop, 'agent', 'Blue or red?')), question: 'Blue or red?', options: ['Blue', 'Red'], facts: [], spoken: 'Blue, or red?', pick: 0, why: 'x', by: 'm' }) })
    await pass(5 * 60_000)
    expect([devices.lights.at(-1), devices.clips.length]).toEqual([1, 1])
  })
  it('and what they said and heard there is none of the talk with Chief', async () => {
    brain.line({ screen: 'live' }); brain.line({ touch: 'talk', to: site.id }); brain.line({ heard: { id: 'n1', text: 'Is the page ready?', to: site.id } })
    await pass(10)
    brain.line({ over: 'tap' }); brain.line({ screen: 'light' }); brain.line({ touch: 'talk' }); brain.line({ heard: { id: 'v1', text: 'Say that again?' } })
    await pass(3_000)
    expect(devices.clips.map((clip) => clip.text).join(' ')).not.toMatch(/page ready/)
  })
})

describe('what this one writes', () => {
  it('is told of once for what comes together, with how far it has thought', async () => {
    brain.line({ thinks: true })
    await pass(1_000)
    const [first] = wrote
    expect(first).toBe(new Date(START).toISOString())
    wrote.length = 0
    // Two exchanges in one breath are two lines.
    for (const id of ['v1', 'v2']) {
      brain.line({ heard: { id, text: 'what needs me' } })
      await devices.says()
    }
    await pass(1_000)
    expect(wrote).toEqual([first])
  })
})

describe('whether the model answers us', () => {
  /** What the model server says to each call, and how many there were. */
  let status: number, calls: number
  beforeEach(() => {
    status = 200
    calls = 0
    vi.stubGlobal('fetch', async () => { calls++; return new Response(status === 200 ? JSON.stringify({ content: [{ type: 'text', text: 'Yes' }] }) : '{}', { status, headers: { 'content-type': 'application/json' } }) })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  // They have spoken with Chief before: who has not hears first of all who it is (first.spec.ts).
  beforeEach(() => { new Book(at).write('talk', { t: new Date(START - 60 * 60_000).toISOString(), heard: 'how is Site', said: 'Site is fine.' }) })
  const again = async (version: string): Promise<void> => {
    await brain.close()
    devices = new FakeDevices()
    brain = await openBrain({ book: new Book(at), reader, devices, model, log: (line) => logged.push(line), version })
    brain.line({ pro: true, quiet: false }); brain.line({ locked: false })
    // The answer comes over real ticks, and the talk begins by the clock.
    for (let i = 0; i < 40 && !devices.clips.length; i++) { await new Promise((done) => setImmediate(done)); await pass(1_000) }
  }
  const says = (): string[] => devices.clips.map(({ text }) => text)

  it('is asked by a test build as it starts, which says once that it runs: not a release, and not the same one again', async () => {
    await again('0.1.6')
    expect([says(), calls]).toEqual([[], 0])
    await again('0.1.6-dev.aaa')
    expect(says()).toEqual(['The new version is on. Ready when you are.'])
    await again('0.1.6-dev.aaa')
    expect(says()).toEqual([])
    await again('0.1.6-dev.bbb')
    expect(says()).toEqual(['The new version is on. Ready when you are.'])
  })

  it('and to who has never spoken with Chief it says who it is, in place of that, once the model answers', async () => {
    at = folder()
    status = 401
    await again('0.1.6-dev.aaa')
    expect(says()).toEqual([])
    status = 200
    for (let i = 0; i < 200 && !devices.clips.length; i++) { await new Promise((done) => setImmediate(done)); await pass(1_000) }
    expect(says()).toEqual([expect.stringMatching(/^Hi, I'm Chief\./)])
    await again('0.1.6-dev.aaa')
    expect(says()).toEqual([])
  })

  it('says it in the language they talk to Chief in, whatever the room said beside the Pro last, and feels it once', async () => {
    for (const [n, heard] of ['how is Site', 'and Docs', 'okay, open it', 'ừ cái thang đó để mai lấy nhé'].entries()) {
      new Book(at).write('talk', { t: new Date(START - (10 - n) * 60_000).toISOString(), heard, said: n === 3 ? '' : 'Sure.' })
    }
    await again('0.1.6')
    await again('0.1.6-dev.ccc')
    expect(says()).toEqual(['The new version is on. Ready when you are.'])
    expect(devices.felt).toEqual(['[cheerful] The new version is on. Ready when you are.'])
  })

  it('and where it refuses, the devices are told, no look begins, and the word comes once it answers', async () => {
    status = 401
    await again('0.1.6-dev.aaa')
    expect([devices.outs, says()]).toEqual([[true], []])
    expect(untilFree()).toBeInstanceOf(Promise)
    status = 200
    for (let i = 0; i < 60 && !devices.clips.length; i++) { await new Promise((done) => setImmediate(done)); await pass(1_000) }
    expect([devices.outs, says()]).toEqual([[true, false], ['The new version is on. Ready when you are.']])
    // The talk that it began holds the looks until it is over.
    brain.line({ over: 'silence' })
    expect(untilFree()).toBeUndefined()
  })
})
