// The parts of Chief's relay that need no server: what an answer used, what a refusal is, and when a wait is over.
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { modelRequest, openWait, refusalOf, tokensOf, usageReader, wordRequest } from './chiefRelay.js'
import { endEvents, event, startEvent, wordEvent } from './chiefRelay.test-support.js'

const bytes = (text: string) => Buffer.from(text, 'utf8')
/** What a stream in pieces of [size] bytes is read as. */
function readIn(text: string, size: number) {
  const usage = usageReader(true), all = bytes(text)
  for (let at = 0; at < all.length; at += size) usage.read(all.subarray(at, at + size))
  return usage.used()
}

describe('what an answer used', () => {
  const answer = startEvent({ input_tokens: 40, cache_creation_input_tokens: 60, cache_read_input_tokens: 9_001, output_tokens: 1 })
    + wordEvent('Dấu tiếng Việt — đúng.') + event('ping') + endEvents({ output_tokens: 25 })

  it.each([1, 7, 64, 100_000])('is the same however the stream is cut into pieces: %i bytes', (size) => {
    expect(readIn(answer, size)).toEqual({ input: 100, cached: 9_001, output: 25 })
  })

  it('counts a tenth for what the relay had read before', () => {
    expect(tokensOf({ input: 100, cached: 9_001, output: 25 })).toBe(100 + 901 + 25)
  })

  it('takes the counts a relay gives only at the end', () => {
    expect(readIn(startEvent({ input_tokens: 0, output_tokens: 0 }) + endEvents({ input_tokens: 500, output_tokens: 7 }), 50)).toEqual({ input: 500, cached: 0, output: 7 })
  })

  it('counts the events of an answer that never said how long it was', () => {
    const used = readIn(startEvent({ input_tokens: 10, output_tokens: 1 }) + Array.from({ length: 300 }, () => wordEvent('a')).join(''), 1_000)
    expect(used).toEqual({ input: 10, cached: 0, output: 301 })
  })

  it.each([
    ['says nothing of it', wordEvent('hello') + event('message_stop')],
    ['says zero', startEvent({ input_tokens: 0, output_tokens: 0 }) + endEvents({ output_tokens: 0 })],
    ['says something that is no count', startEvent({ input_tokens: '12', cache_read_input_tokens: -4, output_tokens: 1.5 })],
    ['says it in broken JSON', 'data: {"usage": {"input_tokens": 5\n\n'],
  ])('is not known from a relay that %s', (_what, stream) => { expect(readIn(stream, 30)).toBeNull() })

  it('is read past a line too long to hold, and never from inside it', () => {
    const huge = `data: ${'x'.repeat(300_000)} "usage": {"input_tokens": 1}\n\n`
    expect(readIn(huge + startEvent({ input_tokens: 77, output_tokens: 1 }), 4_096)).toEqual({ input: 77, cached: 0, output: 1 })
  })

  it('is read from an answer that is not a stream', () => {
    const usage = usageReader(false)
    for (const piece of ['{"content":[{"text":"hi"}],"usa', 'ge":{"input_tokens":12,"output_tokens":3}}']) usage.read(bytes(piece))
    expect(usage.used()).toEqual({ input: 12, cached: 0, output: 3 })
    const broken = usageReader(false)
    broken.read(bytes('{"usage":{"input_tok'))
    expect(broken.used()).toBeNull()
    const huge = usageReader(false)
    huge.read(bytes(`{"text":"${'x'.repeat(2_100_000)}"`))
    huge.read(bytes(',"usage":{"input_tokens":12}}'))
    expect(huge.used()).toBeNull()
  })

  it.each([
    ['what it had read before among them', { prompt_tokens: 900, completion_tokens: 1, total_tokens: 901, prompt_tokens_details: { cached_tokens: 800 } }, { input: 100, cached: 800, output: 1 }],
    ['nothing of what it had read before', { prompt_tokens: 900, completion_tokens: 1, prompt_tokens_details: null }, { input: 900, cached: 0, output: 1 }],
  ])('is read by the names an answer of one word has for it, with %s', (_what, said, used) => {
    const usage = usageReader(false)
    usage.read(bytes(JSON.stringify({ choices: [{ message: { content: 'yes' } }], usage: said })))
    expect(usage.used()).toEqual(used)
  })
})

describe('a request, as the relay gets it', () => {
  it('names our model whatever was asked for, and nothing of whose it is', () => {
    const sent = modelRequest({ model: 'claude-opus', metadata: { user_id: 'device_1' }, messages: [{ role: 'user', content: 'hi' }], stream: true })
    expect(JSON.parse(sent!)).toEqual({ model: 'qwen/qwen4-35b-a3b', messages: [{ role: 'user', content: 'hi' }], stream: true })
  })

  it('is none that would have the relay do or fetch a thing of its own', () => {
    const says = (content: unknown) => ({ messages: [{ role: 'user', content }] })
    expect(modelRequest(says([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }, { type: 'text', text: 'and?' }]))).not.toBeNull()
    for (const body of [says([{ type: 'document', source: { type: 'url', url: 'http://10.0.0.1/' } }]), says([{ type: 'tool_result', content: [{ type: 'image' }] }]), says(7), { messages: {} },
      { ...says('hi'), system: [{ type: 'image' }] }, { ...says('hi'), tools: [{ type: 'bash_20250124', name: 'bash' }] }]) expect(modelRequest(body as Record<string, unknown>)).toBeNull()
  })
})

describe('a question of one word, as the relay gets it', () => {
  const messages = [{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }]

  it('has its words from the caller, and nothing else', () => {
    const sent = wordRequest({ model: 'gpt', user: 'device_1', stream: true, n: 8, max_tokens: 4_000, top_logprobs: 0, tools: [{ type: 'function' }], chat_template: '{{ x }}',
      chat_template_kwargs: { enable_thinking: true, chat_template: '{{ x }}' }, messages: messages.map((one) => ({ ...one, name: 'device_1' })) })
    expect(JSON.parse(sent!)).toEqual({ model: 'qwen/qwen4-35b-a3b', max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false }, messages })
  })

  it('is none that is not of words alone', () => {
    for (const content of [[{ type: 'text', text: 'hi' }], [{ type: 'image_url', image_url: { url: 'http://10.0.0.1/' } }], undefined, null, 7]) expect(wordRequest({ messages: [{ role: 'user', content }] })).toBeNull()
    for (const none of [undefined, 'hi', {}, [null], ['hi']]) expect(wordRequest({ messages: none })).toBeNull()
  })
})

describe('a refusal', () => {
  it.each([
    [400, 'This model\'s maximum context length is 262144 tokens. However, you requested 300000', 'too_long'],
    [400, '{"error":{"message":"prompt is too long: 300000 tokens > 262144 maximum"}}', 'too_long'],
    [413, '', 'too_long'],
    [400, '{"error":"tools.0.input_schema: field required"}', 'invalid'],
    [422, 'no', 'invalid'],
    [429, '', 'busy'], [503, '', 'busy'], [529, '', 'busy'], [408, '', 'busy'],
    [401, '', 'key'], [402, '', 'key'], [403, '', 'key'], [404, '', 'key'],
    [500, '', 'down'], [502, '<html>', 'down'], [418, '', 'down'],
  ] as const)('%i "%s" is %s', async (status, said, refusal) => {
    expect(await refusalOf(new Response(said, { status }))).toBe(refusal)
  })

  it('reads no more of it than says why', async () => {
    let given = 0
    const endless = new ReadableStream<Uint8Array>({ pull(controller) { given++; controller.enqueue(bytes('x'.repeat(1_000))) } })
    expect(await refusalOf(new Response(endless, { status: 400 }))).toBe('invalid')
    expect(given).toBeLessThan(10)
  })
})

describe('a wait for the relay', () => {
  const caller = (over: Partial<ServerResponse> = {}) => Object.assign(new EventEmitter(), { destroyed: false, writableFinished: false, ...over }) as unknown as ServerResponse & EventEmitter
  const limits = { silenceMs: 10_000, wholeMs: 60_000 }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('is over after a silence, which each byte starts again', () => {
    const wait = openWait(caller(), limits)
    vi.advanceTimersByTime(9_999)
    wait.heard()
    vi.advanceTimersByTime(9_999)
    expect(wait.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(wait.signal.aborted).toBe(true)
    expect(wait.ended()).toBe('silent')
  })

  it('is over at its whole time, however much comes', () => {
    const wait = openWait(caller(), limits)
    for (let s = 0; s < 59; s++) { vi.advanceTimersByTime(1_000); wait.heard() }
    expect(wait.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1_000)
    expect(wait.ended()).toBe('late')
  })

  it('is over when the caller leaves, also one that had left before, and not when it had its answer', () => {
    const left = caller(), wait = openWait(left, limits)
    left.emit('close')
    expect(wait.signal.aborted).toBe(true)
    expect(wait.ended()).toBe('gone')
    expect(openWait(caller({ destroyed: true }), limits).ended()).toBe('gone')
    const answered = caller({ writableFinished: true }), done = openWait(answered, limits)
    answered.emit('close')
    expect(done.signal.aborted).toBe(false)
  })

  it('leaves no timer and no listener once closed', () => {
    const one = caller(), before = vi.getTimerCount(), wait = openWait(one, limits)
    expect(vi.getTimerCount()).toBe(before + 2)
    wait.close()
    expect(vi.getTimerCount()).toBe(before)
    expect(one.listenerCount('close')).toBe(0)
  })
})
