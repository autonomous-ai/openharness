// The brain on one of the person's computers: whether it thinks there, and what it makes of what another one wrote. Its
// sessions are by hand here; what they are and do has specs of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sawOf } from '../shared/saw.js'
import type { Brain, ChiefAgent } from '../types.js'
import { openBrain } from './brain.js'
import { untilFree } from './reason.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** Each session that is open, by its name. */
const { sessions, opened } = vi.hoisted(() => ({ sessions: [] as string[], opened: [] as string[] }))
// This computer's own microphone tells nothing here.
vi.mock('./microphone.js', async (real) => ({ ...await real<object>(), isMicHeld: async () => false, watchMic: () => () => {} }))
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

it('history off makes no page request, learning request or training key', async () => {
  await brain.close()
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    return Response.json({ ready: false, learning: false })
  })
  try {
    const past = vi.fn(async () => ({ answers: [], more: false }))
    const own = vi.fn(() => ({ url: 'http://127.0.0.1:1/own' }))
    brain = await openBrain({ book: new Book(at), reader: Object.assign(reader, { past }), devices, model: { ...model, own }, log: () => {} })
    brain.line({ thinks: true })
    await pass(100)
    expect([past.mock.calls.length, requests.length, own.mock.calls.length]).toEqual([0, 0, 0])
    expect(existsSync(join(at, 'past.json'))).toBe(false)
    const keys: unknown[] = []
    new Book(at).news('settings', line => { if (line.own) keys.push(line.own) })
    expect(keys).toEqual([])
  } finally { vi.unstubAllGlobals() }
})

describe('old sessions and training', () => {
  const started = async () => {
    await brain.close()
    const past = vi.fn(async () => ({ answers: [], more: false }))
    const own = vi.fn(() => ({ url: 'http://127.0.0.1:1/own' }))
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ready: false, learning: false }))
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.includes('/own/') ? fetch(url, init) : Response.json({ content: [] }))
    brain = await openBrain({ book: new Book(at), reader: Object.assign(reader, { past }), devices, model: { ...model, own }, log: () => {} })
    brain.line({ thinks: true })
    await pass(100)
    return { past, own, fetch }
  }
  afterEach(() => vi.unstubAllGlobals())

  it.each([{ imported: true }, { by: 'own' }, { enough: true }])('keeps learning with existing evidence %j, unless disabled', async (evidence) => {
    const book = new Book(at)
    book.write('decisions', { id: 'd1', t: new Date(START).toISOString(), kind: 'design', agent: site.id, machine: 'm1', message: 7, saw: sawOf(reader.write(site, 'agent', 'Topics or dates?')), question: 'Topics or dates?', options: ['Topics', 'Dates'], facts: [], spoken: 'Topics or dates?', pick: 0, why: '', ...evidence })
    const { fetch } = await started()
    expect(fetch).toHaveBeenCalledOnce()
    book.write('settings', { history: false })
    const again = await started()
    expect(again.own).not.toHaveBeenCalled()
    expect(again.past).not.toHaveBeenCalled()
  })
  it('an accepted upload keeps learning on, but never overrides a later off', async () => {
    const book = new Book(at)
    book.write('settings', { trained: true })
    expect((await started()).fetch).toHaveBeenCalledOnce()
    book.write('settings', { history: false })
    expect((await started()).fetch).not.toHaveBeenCalled()
  })
  it('history off keeps new decisions local even when enough have accumulated to train', async () => {
    const book = new Book(at)
    for (let n = 0; n < 300; n++) {
      const t = new Date(START - (n + 1) * 60_000).toISOString()
      book.write('decisions', { id: 'd' + n, t, called: t, kind: 'design', agent: site.id, machine: 'm1', message: n + 1, question: 'Topics or dates?', options: ['Topics', 'Dates'], facts: [], spoken: 'Topics or dates?', pick: 0, why: '', call: 1, words: 'Dates', how: 'typed', by: 'm' })
    }
    const { fetch, past, own } = await started()
    await pass(60_000)
    expect([fetch.mock.calls.length, past.mock.calls.length, own.mock.calls.length]).toEqual([0, 0, 0])
  })
  it('a key is no evidence, and a torn setting fails closed', async () => {
    const book = new Book(at)
    book.write('settings', { own: 'a'.repeat(43) })
    expect((await started()).own).not.toHaveBeenCalled()
    book.write('settings', { history: true })
    writeFileSync(join(at, 'settings.jsonl'), '{"history":false', { flag: 'a' })
    expect((await started()).own).not.toHaveBeenCalled()
  })
  it('starts and stops with a choice from another computer, including an in-flight request', async () => {
    const { fetch } = await started()
    let signal: AbortSignal | undefined
    fetch.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>(resolve => signal!.addEventListener('abort', () => resolve(Response.json({ learning: false }))))
    })
    const other = new Book(folder('bbbbbbbb'))
    let changed = ''
    await there(book => { changed = book.write('settings', { history: true }).w }, other)
    expect(signal?.aborted).toBe(false)
    await there(book => book.write('settings', { history: false }, changed), other)
    expect(signal?.aborted).toBe(true)
    await pass(60_000)
    expect(fetch).toHaveBeenCalledOnce()
    expect(sessions).toContain('think')
  })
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
      asked.push({ url: String(url), model: name, what: text.includes('Heard now: ') ? 'whom' : text.includes('The ways to answer it:') ? 'reads' : 'else' })
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'chief', logprob: -0.01 }] }] } }] }))
    })
    brain = await openBrain({ book: new Book(at), reader, devices, model: { ...model, minds: { word: { baseUrl: 'http://127.0.0.1:2', model: 'words' } } }, log: () => {} })
    const message = reader.write(site, 'agent', 'Print the new menu tomorrow?')
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'design', agent: site.id, machine: 'm1', message: message.n, saw: sawOf(message), question: 'Print the new menu tomorrow?', options: ['Yes, print it', 'No, wait with it'], facts: [], spoken: 'The new menu is done. Print it tomorrow?', pick: 0, why: 'x', by: 'm', isPrivate: false }) })
    brain.line({ pro: true, quiet: false })
    brain.line({ touch: 'next', decision: 'd1-bbb' })
    await pass(500)
    for (const [i, text] of ['the painters would want to see it first', 'that will be a cold one then', 'maybe it was the other door after all'].entries()) { brain.line({ heard: { id: `v${i}`, text } }); await pass(3_000) }
    expect(new Set(asked.map(({ what }) => what))).toEqual(new Set(['whom', 'reads']))
    expect(asked.filter(({ url, model: name }) => !url.startsWith('http://127.0.0.1:2/') || name !== 'words')).toEqual([])
  })
  // Two of them need its odds, which a model of theirs has none of: those are asked of nobody.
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
    const small = asked.filter(({ text }) => /Heard now: |The ways to answer it:|since they began: |^The agents: /.test(text))
    expect(small.length).toBeGreaterThan(0)
    expect(small.filter(({ url, text }) => !url.startsWith('http://127.0.0.1:3/') || !/since they began: |^The agents: /.test(text))).toEqual([])
  })
})

describe('in Auto', () => {
  const page = () => ({ id: 'd1-bbb', t: new Date(START).toISOString(), kind: 'design', agent: site.id, machine: 'm1', message: 7, saw: sawOf(reader.write(site, 'agent', 'Topics or dates?')), question: 'Topics or dates?', options: ['Topics', 'Dates'], facts: [], spoken: 'Topics, or dates?', pick: 0, why: '', by: 'own', sure: 0.95, enough: true, proposed: 0 })
  /** The model's one word on whether it is a small thing (decide/final.ts). */
  let word: string
  beforeEach(() => {
    word = 'free'
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      if (!body.includes('Write one word: free or ask.')) throw new Error('unreachable')
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: -0.01 }] }] } }] }))
    })
  })
  afterEach(() => vi.unstubAllGlobals())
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
  const asks = (): string[] => devices.clips.map(({ text }) => text).filter((text) => /(?:minute|time)\?|Blue|One thing needs you/.test(text)), t = new Date(START).toISOString()
  const over = (): void => { const clip = devices.clips.at(-1); if (clip) brain.line({ said: { id: clip.id, ok: true } }); brain.line({ over: 'silence' }) }
  /** Chief has said who it is, and one of another computer's is there. */
  const waits = async (more: Record<string, unknown> = {}): Promise<void> => {
    brain.line({ pro: true, quiet: false }); brain.line({ locked: false }); brain.line({ screen: 'light' })
    await pass(5 * 60_000); over(); await pass(5 * 60_000); over()
    await there((book) => { book.write('decisions', { id: 'd1-bbb', t, kind: 'design', agent: site.id, machine: 'm1', message: 7, saw: sawOf(reader.write(site, 'agent', 'Blue or red?')), question: 'Blue or red?', options: ['Blue', 'Red'], facts: [], isPrivate: false, spoken: 'Blue, or red?', pick: 0, why: 'x', by: 'm', ...more }) })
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
    for (const [n, heard] of ['how is Site', 'and Docs', 'okay, open it', 'ừ cái thang đó để mai lấy nhé'].entries()) new Book(at).write('talk', { t: new Date(START - (10 - n) * 60_000).toISOString(), heard, said: 'Sure.' })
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
