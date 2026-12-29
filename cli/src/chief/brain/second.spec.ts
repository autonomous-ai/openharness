import { describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { needsThought } from './heard.js'
import { openNotes } from './notes.js'
import { LookFailed } from './reason.js'
import { openSecond, readSecond, SECOND_MS, type Answered } from './second.js'
import { FakeReader, folder } from './testing/fakes.js'

const from = { answer: 'Shop stopped: its key is missing.', tongue: 'en' as const, source: 'The provider checks the company until Thursday 7. It costs 49 a month.' }
const wrote = (verdict: string, say = ''): string => `Here:\n\`\`\`json\n${JSON.stringify({ found: 'x', verdict, say })}\n\`\`\``

describe('what was found', () => {
  it('is one sentence that adds or changes something', () => {
    expect(readSecond(wrote('adds', 'The provider checks the company until Thursday.'), from)).toEqual({ say: 'One more thing: The provider checks the company until Thursday.' })
    expect(readSecond(wrote('adds', 'One more thing: the plan costs 49 a month.'), from)).toEqual({ say: 'One more thing: the plan costs 49 a month.' })
    expect(readSecond(wrote('changes', 'The key has come.'), from)).toEqual({ say: 'I was wrong: The key has come.' })
    expect(readSecond(wrote('adds', 'Nhà cung cấp còn kiểm tra đến thứ Năm.'), { ...from, tongue: 'vi' })).toEqual({ say: 'Thêm một điều: Nhà cung cấp còn kiểm tra đến thứ Năm.' })
  })
  it('is nothing most of the time, and never what cannot be said', () => {
    expect(readSecond(wrote('nothing'), from)).toMatchObject({ not: 'nothing' })
    for (const text of ['no idea', '{"verdict": 3}', '']) expect(readSecond(text, from)).toMatchObject({ not: 'unreadable' })
    for (const say of ['', 'Shall I ask them?', "I've told Shop to wait.", 'It costs 900 a month.', 'Nhà cung cấp còn kiểm tra đến thứ Năm.', 'word '.repeat(80)]) expect(readSecond(wrote('adds', say), from), say).toMatchObject({ not: 'unsayable', why: expect.any(String) })
    expect(readSecond(wrote('adds', 'Shop has stopped, as its key is missing.'), from)).toMatchObject({ not: 'said already' })
  })
})

describe('what it reads', () => {
  const answered = (more: Partial<Answered> = {}): Answered => ({ heard: 'why is the shop stuck', answer: 'Its key is missing.', clip: 1, listen: false, tongue: 'en', view: false, step: '', ...more })
  const asked = async (reader: FakeReader, one: Answered): Promise<string> => {
    let text = ''
    const notes = await openNotes({ book: new Book(folder()), log: () => {} })
    notes.addRule('nothing goes out on a Friday')
    const second = openSecond({ reader, notes, say: async () => true, log: () => {}, reason: async (given) => { text = given.text; return { text: wrote('nothing'), ms: 1 } } })
    second.after(one)
    while (!text) await new Promise((done) => setImmediate(done))
    return text
  }

  it('is the words of the agents it is about, within its room', async () => {
    const reader = new FakeReader()
    for (const name of ['Site', 'Docs', 'Mail', 'Prices', 'Lamps']) reader.write(reader.add(name), 'agent', 'All is well here.')
    const shop = reader.add('Shop')
    for (let i = 0; i < 60; i++) reader.write(shop, 'agent', `${i} ${'and more of it '.repeat(200)}`)
    const provider = reader.add('Provider')
    reader.write(provider, 'agent', 'The shop waits for the company check.')
    const text = await asked(reader, answered())
    expect(text.match(/^=== /gm)!.length).toBeLessThanOrEqual(4)
    expect(text.indexOf('=== Shop')).toBeGreaterThan(0)
    expect(text).toContain('=== Provider')
    expect(text).toContain('#60 ')
    expect(text.length).toBeLessThan(40_000)
    expect(text).toContain('- nothing goes out on a Friday')
    expect(text).toMatch(/They did not ask for your view\.\nWrite "say" in English\.$/)
  })
  it('is the newest agents when it is about none by name', async () => {
    const reader = new FakeReader()
    reader.write(reader.add('Site'), 'agent', 'All is well here.')
    expect(await asked(reader, answered({ heard: 'is that right', answer: 'Yes.' }))).toContain('=== Site')
  })
})

it('gives up after its time, and says in the log why there was none', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const reader = new FakeReader(), logged: string[] = []
    let stop: AbortSignal | undefined
    let fail: (error: Error) => void = () => {}
    const second = openSecond({ reader, notes: await openNotes({ book: new Book(folder()), log: () => {} }), say: async () => true, log: (line) => { logged.push(line) }, reason: ({ signal }) => { stop = signal; return new Promise((_, failed) => { fail = failed }) } })
    const one: Answered = { heard: 'why', answer: 'x', clip: 1, listen: false, tongue: 'en', view: false, step: '' }
    second.after(one)
    while (!stop) await Promise.resolve()
    vi.advanceTimersByTime(SECOND_MS)
    expect(stop.aborted).toBe(true)
    stop = undefined
    second.after(one)
    while (!stop) await Promise.resolve()
    fail(new LookFailed('used up'))
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(logged).toEqual(['second: none came: used up'])
  } finally { vi.useRealTimers() }
})

it('is worth it for a question that asks for more than what is', () => {
  for (const text of ['why is the shop stuck', 'what should I do', 'is that right?', 'are you sure', 'which one is better', "what's the risk", 'compare the two', 'should we wait', 'what happens if we open it', 'what do you think', 'is it safe', 'tại sao shop kẹt', 'nên làm gì', 'có đúng không', 'nếu mở luôn thì sao']) expect(needsThought(text), text).toBe(true)
  for (const text of ["what's Site doing", 'who is stuck', "what's going on", 'how far is Cleaner', 'open it', 'yes', 'tell Docs to wait', 'did you send it', 'có gì mới không', 'Site tới đâu rồi']) expect(needsThought(text), text).toBe(false)
})
