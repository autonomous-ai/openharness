import { getEventListeners } from 'node:events'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AT_ONCE, chancesOf, holdLooks, LookFailed, oddsOf, reason, underWay, untilFree, whenAsked, type Reasoned } from './reason.js'

/** A model that answers when it is told to. What was stopped is closed on its side too. */
let server: Server
let open: Array<{ text: string; response: ServerResponse }>
let asked: string[]
let stopped: string[]
/** What each call asked to think, and how much it may write with that. */
let room: Array<[number, number]>
let base: Pick<Reasoned, 'system' | 'access' | 'thinking' | 'maxTokens' | 'timeoutMs'>
let release: Array<() => void>

beforeEach(async () => {
  open = []
  asked = []
  stopped = []
  room = []
  release = []
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { messages, thinking, max_tokens: most } = JSON.parse(body) as { messages: Array<{ content: string }>; thinking: { budget_tokens: number }; max_tokens: number }
      const text = messages[0].content
      room.push([thinking.budget_tokens, most])
      const one = { text, response }
      asked.push(text)
      open.push(one)
      response.on('close', () => {
        open = open.filter((other) => other !== one)
        if (!response.writableFinished) stopped.push(text)
      })
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = { system: 's', access: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }, thinking: 1, maxTokens: 2, timeoutMs: 5_000 }
})
afterEach(async () => {
  for (const free of release) free()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
})

const hold = (): (() => void) => { const free = holdLooks(); release.push(free); return free }
const look = (text: string, more: Partial<Reasoned> = {}): Promise<string> => { const found = reason({ ...base, text, ...more }).then((one) => one.text); found.catch(() => { /* a spec that ends before it */ }); return found }
const until = async (is: () => boolean): Promise<void> => { while (!is()) await new Promise((done) => setImmediate(done)) }
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done)) }
const answer = (text: string): void => { open.find((one) => one.text === text)!.response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: `about ${text}` }], usage: { input_tokens: 3, output_tokens: 4 } })) }

it('gives back what it wrote and what it thought', async () => {
  const found = reason({ ...base, text: 'site' })
  await until(() => open.length === 1)
  answer('site')
  expect(await found).toEqual({ text: 'about site', thought: 'hm', ms: expect.any(Number), tokens: 7 })
})

it('never asks to think less than a server takes, and keeps the room beside it', async () => {
  void look('small', { thinking: 1_000, maxTokens: 1_500 })
  void look('large', { thinking: 2_500, maxTokens: 3_500 })
  await until(() => room.length === 2)
  expect(room).toEqual([[1_024, 1_524], [2_500, 3_500]])
})

it('asks for its answer in pieces while someone watches, and gives back the same', async () => {
  const told: string[] = []
  const found = reason({ ...base, text: 'site', onWords: (soFar) => told.push(soFar) })
  await until(() => open.length === 1)
  const event = (data: object): string => `event: x\ndata: ${JSON.stringify(data)}\n\n`
  const { response } = open[0]!
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(event({ type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 1 } } }) + event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }))
  // In the middle of a letter, and of a line.
  const bytes = Buffer.from(event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'được' } })), at = bytes.indexOf(Buffer.from('ợ')) + 1
  response.write(bytes.subarray(0, at))
  await settle()
  response.write(bytes.subarray(at))
  response.write(event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }) + event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'about ' } }) + event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'site' } }))
  response.end(event({ type: 'message_delta', usage: { output_tokens: 4 } }) + event({ type: 'message_stop' }))
  expect(await found).toEqual({ text: 'about site', thought: 'được', ms: expect.any(Number), tokens: 7 })
  expect(told).toEqual(['được', 'được\nabout ', 'được\nabout site'])

  const cut = reason({ ...base, text: 'docs', onWords: () => {} })
  cut.catch(() => {})
  await until(() => open.some((one) => one.text === 'docs'))
  open.find((one) => one.text === 'docs')!.response.writeHead(200, { 'content-type': 'text/event-stream' }).end(event({ type: 'message_start' }))
  await expect(cut).rejects.toMatchObject({ kind: 'unreachable' })
})

it('takes a whole answer from one that gives none in pieces', async () => {
  const found = reason({ ...base, text: 'site', onWords: () => {} })
  await until(() => open.length === 1)
  answer('site')
  expect(await found).toMatchObject({ text: 'about site', tokens: 7 })
})

describe('while the person speaks, or waits for an answer', () => {
  it('no look begins, those that run are stopped, and all come after, the stopped ones first', async () => {
    const [site, docs] = [look('site'), look('docs')]
    await until(() => open.length === 2)
    const free = hold()
    // The model is free at once: nothing of it is still computed there.
    await until(() => open.length === 0)
    expect(stopped.sort()).toEqual(['docs', 'site'])
    const shop = look('shop')
    await settle()
    expect(asked).toHaveLength(2)
    free()
    await until(() => open.length === 3)
    expect(asked.slice(2, 4).sort()).toEqual(['docs', 'site'])
    expect(asked[4]).toBe('shop')
    for (const text of ['site', 'docs', 'shop']) answer(text)
    // Whoever asked for them never knew.
    expect(await Promise.all([site, docs, shop])).toEqual(['about site', 'about docs', 'about shop'])
  })

  it('what they wait for themselves begins, and is not stopped', async () => {
    const free = hold()
    const thought = look('their question', { theirs: true })
    await until(() => open.length === 1)
    hold()()
    await settle()
    expect(open.map((one) => one.text)).toEqual(['their question'])
    answer('their question')
    expect(await thought).toBe('about their question')
    free()
  })

  it('two holds need two releases, and one release counts once', async () => {
    const [one, other] = [hold(), hold()]
    void look('site')
    one()
    one()
    await settle()
    expect(asked).toEqual([])
    const waiting = untilFree()!
    let free = false
    void waiting.then(() => { free = true })
    await settle()
    expect(free).toBe(false)
    other()
    await waiting
    await until(() => open.length === 1)
    expect(untilFree()).toBeUndefined()
  })

  it('a look given up while it waits is over, and does not come back', async () => {
    const stop = new AbortController()
    const running = look('site', { signal: stop.signal })
    await until(() => open.length === 1)
    const free = hold()
    await until(() => open.length === 0)
    stop.abort()
    expect(await running.catch((error: LookFailed) => error.kind)).toBe('cancelled')
    free()
    await settle()
    expect(asked).toEqual(['site'])
  })
})

it('runs so many at once, those first that are, and theirs beside them all', async () => {
  const many = Array.from({ length: AT_ONCE + 2 }, (_, i) => look(`agent ${i}`))
  await until(() => open.length === AT_ONCE)
  void look('one that asks', { first: true })
  const theirs = look('theirs', { theirs: true })
  await until(() => open.length === AT_ONCE + 1)
  expect(asked.at(-1)).toBe('theirs')
  answer('agent 0')
  await until(() => asked.length === AT_ONCE + 2)
  expect(asked.at(-1)).toBe('one that asks')
  answer('theirs')
  expect(await theirs).toBe('about theirs')
  expect(await many[0]).toBe('about agent 0')
})

describe('what is behind all the others', () => {
  const QUIET = 5_000
  let over: AbortController
  // Its quiet passes when a spec says so. What the server and the calls to it wait by is not of this clock.
  beforeEach(() => { over = new AbortController(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { over.abort(); holdLooks()(); vi.useRealTimers() })
  const behind = (text: string): Promise<string> => look(text, { behind: QUIET, signal: over.signal })
  const quiet = async (ms = QUIET): Promise<void> => { await settle(); vi.advanceTimersByTime(ms); await settle() }

  it('begins once nothing else was under way for a while, and then goes on without a wait', async () => {
    const site = look('site')
    await until(() => open.length === 1)
    const past = behind('past')
    await quiet(10 * QUIET)
    expect(asked).toEqual(['site'])
    answer('site')
    await site
    // Another look comes and goes a moment after: the quiet begins anew with its end.
    await quiet(QUIET - 1_000)
    const docs = look('docs')
    await until(() => open.length === 1)
    answer('docs')
    await docs
    await quiet(QUIET - 1)
    expect(asked).toEqual(['site', 'docs'])
    vi.advanceTimersByTime(1)
    await until(() => open.length === 1)
    answer('past')
    await past
    void behind('and the next')
    await until(() => open.length === 1)
    expect(asked).toEqual(['site', 'docs', 'past', 'and the next'])
  })

  it('waits for what waits, and takes no place of a look', async () => {
    void behind('past'); void behind('past too')
    await quiet()
    await until(() => open.length === 2)
    for (let i = 0; i <= AT_ONCE; i++) void look(`agent ${i}`)
    // All the places there are, beside those two.
    await until(() => open.length === AT_ONCE + 2)
    void behind('one more')
    for (let i = 0; i < AT_ONCE; i++) answer(`agent ${i}`)
    await until(() => asked.includes(`agent ${AT_ONCE}`))
    await quiet()
    expect(asked).not.toContain('one more')
    answer(`agent ${AT_ONCE}`)
    await until(() => open.length === 2)
    await quiet()
    await until(() => asked.includes('one more'))
  })

  it('does not begin while they talk or Think is due, and is stopped when they speak', async () => {
    const [one, other] = [underWay(), underWay()]
    void behind('past')
    await quiet()
    one(); one()
    await quiet()
    // The other is still there, and what is over is over once.
    expect(asked).toEqual([])
    other()
    await quiet()
    await until(() => open.length === 1)
    const free = hold()
    await until(() => open.length === 0)
    await quiet()
    free()
    await quiet(QUIET - 1)
    expect(asked).toEqual(['past'])
    vi.advanceTimersByTime(1)
    await until(() => open.length === 1)
    expect(asked).toEqual(['past', 'past'])
  })
})

it('leaves nothing on a signal that lives as long as Chief', async () => {
  const chief = new AbortController()
  const found = look('one', { signal: chief.signal })
  await until(() => open.length === 1)
  answer('one')
  await found
  expect(getEventListeners(chief.signal, 'abort')).toHaveLength(0)
})

// "Your own model" (part 9): a model of theirs gives no odds. The one word is asked as text, and anything but it is the safe side.
describe('one word of a model of theirs', () => {
  let theirs: Server, said: string, status: number, got: Array<{ path: string; body: string }>
  beforeEach(async () => {
    got = []; said = 'Yes.'; status = 200
    theirs = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => { body += part }).on('end', () => {
        got.push({ path: request.url!, body })
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: said }] }))
      })
    })
    await new Promise<void>((done) => theirs.listen(0, '127.0.0.1', done))
  })
  afterEach(async () => { theirs.closeAllConnections(); await new Promise((done) => theirs.close(done)) })
  const access = () => ({ baseUrl: `http://127.0.0.1:${(theirs.address() as AddressInfo).port}`, model: 'their-think', key: async () => 'k', isTheirs: true as const })
  const asking = { system: 'Is it so?', text: 'the notes', timeoutMs: 5_000, signal: new AbortController().signal }

  it('is asked as text, and only its word counts as it: anything else is the other side, the safe one', async () => {
    const odds: number[] = []
    for (const one of ['Yes.', 'yes', 'No', 'Maybe.', 'Yes, but not all of it', '']) { said = one; odds.push(await oddsOf({ ...asking, access: access(), of: 'yes', against: 'no' })) }
    expect(odds).toEqual([6, 6, -6, -6, -6, -6])
    expect(got.every(({ path }) => path === '/v1/messages')).toBe(true)
    // It may not think first: with 8 tokens deepseek-flash wrote only a thinking block, all 205 times (2026-12-30).
    expect(JSON.parse(got[0]!.body)).toMatchObject({ model: 'their-think', temperature: 0, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: 'the notes' }] })
    expect(JSON.parse(got[0]!.body).system).toMatch(/^Is it so\?\n\nAnswer with one word: yes or no\.$/)
  })

  it('tells how their model does to its own mind, and nothing to what watches ours', async () => {
    const heard: string[] = [], ours: boolean[] = [], untold = whenAsked((is) => { ours.push(is) })
    const at = { ...access(), heard: (how: string) => { heard.push(how) } }
    await reason({ system: 's', text: 't', access: at, thinking: 0, maxTokens: 8, timeoutMs: 5_000 })
    for (status of [401, 500]) await expect(reason({ system: 's', text: 't', access: at, thinking: 0, maxTokens: 8, timeoutMs: 5_000 })).rejects.toBeInstanceOf(LookFailed)
    status = 200
    const stop = new AbortController(), asked = oddsOf({ ...asking, access: at, of: 'yes', against: 'no', signal: stop.signal })
    stop.abort()
    await asked.catch(() => undefined)
    untold()
    expect(heard).toEqual(['took', 'key', 'down'])
    expect(ours).toEqual([])
  })

  it('names one of the words, or none can be read', async () => {
    said = 'B'
    expect(await chancesOf({ ...asking, access: access(), words: ['a', 'b', 'c'] })).toEqual([0, 1, 0])
    said = 'I would say B'
    await expect(chancesOf({ ...asking, access: access(), words: ['a', 'b', 'c'] })).rejects.toThrow(new LookFailed('unreadable'))
  })

  it("takes no key of an agent's to their model, whatever is asked", async () => {
    const key = `shop_${'a1b2c3d4'.repeat(4)}`
    await reason({ system: 's', text: `the key is ${key}`, access: access(), thinking: 0, maxTokens: 20, timeoutMs: 5_000 })
    await oddsOf({ ...asking, text: `the key is ${key}`, access: access(), of: 'yes', against: 'no' })
    expect(got.map(({ body }) => body).join()).not.toContain(key)
  })
})
