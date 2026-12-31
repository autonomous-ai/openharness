// The parts of Chief's relay that need no server: what an answer used, what a refusal is, and when a wait is over.
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventsOf, modelRequest, openWait, refusalOf, tokensOf, usageReader, wholeOf, wordRequest } from './chiefRelay.js'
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

describe('what goes on of a stream', () => {
  /** What goes on of [text] in pieces of [size] bytes, and how it ended. */
  const through = (text: string, size = 100_000): [string, string] => {
    const events = eventsOf(), all = bytes(text), out: Uint8Array[] = []
    for (let at = 0; at < all.length && !events.failed; at += size) out.push(events.read(all.subarray(at, at + size)))
    if (!events.failed) out.push(events.end())
    return [Buffer.concat(out).toString('utf8'), events.failed ? 'failed' : events.whole ? 'whole' : 'cut']
  }
  const block = (index: number, content_block: object, ...deltas: object[]) => event('content_block_start', { index, content_block }) + deltas.map((delta) => event('content_block_delta', { index, delta })).join('') + event('content_block_stop', { index })
  const answer = startEvent() + event('ping') +
    block(0, { type: 'thinking', thinking: '', signature: '' }, { type: 'thinking_delta', thinking: 'hm' }, { type: 'signature_delta', signature: 'c2ln' }) +
    block(1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Dấu tiếng Việt — đúng.\n\ntwo' }) +
    block(2, { type: 'tool_use', id: 't1', name: 'n', input: {} }, { type: 'input_json_delta', partial_json: '{"a":' }, { type: 'input_json_delta', partial_json: '1}' }) + endEvents()

  it.each([1, 7, 64, 100_000])('is each event of the format, however it is cut into pieces: %i bytes', (size) => {
    expect(through(answer, size)).toEqual([answer, 'whole'])
    expect(through(answer.replace(/\n/g, '\r\n'), size)).toEqual([answer, 'whole'])
    expect(through(answer.slice(0, -2), size)).toEqual([answer, 'whole'])
    expect(through(wordEvent('a') + event('error', { error: { message: 'why' } }) + answer, size)).toEqual([wordEvent('a'), 'failed'])
  })

  // The fields it had on staging, 2026-12-30: no thought is signed, and what has not ended says nothing of it.
  it('is an answer as our relay gives it, which leaves some of the format out', () => {
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'qwen/qwen4-35b-a3b', content: [], usage: { input_tokens: 9, output_tokens: 0 } }
    const thought = block(0, { type: 'thinking', thinking: '' }, { type: 'thinking_delta', thinking: 'hm' }), call = block(1, { type: 'tool_use', id: 't1', name: 'n', input: {} }, { type: 'input_json_delta', partial_json: '{}' })
    expect(through(event('message_start', { message }) + thought + call + event('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 2 } }) + event('message_stop')))
      .toEqual([startEvent(message.usage) + thought + call + event('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 2 } }) + event('message_stop'), 'whole'])
  })

  it('is an event as soon as it is whole', () => {
    const events = eventsOf()
    expect(Buffer.from(events.read(bytes(wordEvent('a') + wordEvent('b').slice(0, -1)))).toString()).toBe(wordEvent('a'))
    expect(Buffer.from(events.read(bytes('\n'))).toString()).toBe(wordEvent('b'))
  })

  it.each([
    ['named so', 'event: error\ndata: words\n\n'], ['that says so', 'data: {"type":"error"}\n\n'], ['of another format', 'data: {"error":{"message":"words"}}\n\n'],
    ['with its end cut off', 'event: error\ndata: {"error":'], ['that calls itself a ping', 'event: ping\ndata: {"type":"ping","error":"words"}\n\n'],
    ['in the place of why it ended', event('message_delta', { delta: { stop_reason: 'why: words' } })], ['in the place of a name', event('message_start', { message: { id: 'why: words', content: [] } })],
    ['in the place of words', event('content_block_delta', { index: 0, delta: { error: 'words' } })], ['in the place of a message', event('message_start', { message: { error: 'words' } })],
  ])('ends at an error %s', (_what, said) => { expect(through(wordEvent('a') + said)).toEqual([wordEvent('a'), 'failed']) })

  it('has none of the relay\'s own words beside the format\'s, only a sign that it is there', () => {
    expect(through(': words of the relay\n\n' + 'id: words\nretry: 5\n: words\n' + wordEvent('a') + event('words', { a: 'words' }) + 'data: words\n\n' + 'event: words\n' + wordEvent('b').split('\n').slice(1).join('\n') +
      event('ping', { message: 'words' }) + event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null, error: 'words' }, usage: { output_tokens: 2, why: 'words' }, why: 'words' }) + event('message_stop', { why: 'words' }) + 'data: [DONE]\n\n'))
      .toEqual([':\n\n:\n\n' + wordEvent('a') + event('ping') + endEvents({ output_tokens: 2 }), 'whole'])
  })

  it('is a sign that the relay is there as soon as it gives one, though nothing ends it', () => {
    expect(Buffer.from(eventsOf().read(bytes(': words\n'))).toString()).toBe(':\n\n')
  })

  it.each([['with nothing said', ': words\n\n'], ['in the middle', wordEvent('a')], ['with an error of no format', wordEvent('a') + 'data: {"object":"error","message":"words"}\n\n']])('is not whole when it ends %s', (_what, said) => {
    expect(through(said)[1]).toBe('cut')
    expect(through(said)[0]).not.toContain('words')
  })

  it('ends at an event too long for one, and reads a long one in no more than its time', () => {
    expect(through(`data: ${'x'.repeat(3_000_000)}`, 64 * 1024)).toEqual(['', 'failed'])
    const began = performance.now(), long = wordEvent('x'.repeat(1_000_000))
    expect(through(long, 16)[0]).toBe(long)
    expect(performance.now() - began).toBeLessThan(3_000)
  })
})

describe('what goes on of an answer that is not a stream', () => {
  const through = (what: 'model' | 'word', said: unknown): unknown => {
    const answer = wholeOf(what)
    answer.read(bytes(JSON.stringify(said)))
    const whole = Buffer.from(answer.end()).toString('utf8')
    expect([answer.failed, answer.whole]).toEqual(whole ? [false, true] : [true, false])
    return whole ? JSON.parse(whole) : null
  }
  const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'qwen/qwen4-35b-a3b', stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 30, output_tokens: 4 },
    content: [{ type: 'thinking', thinking: 'hm', signature: 'c2ln' }, { type: 'text', text: 'one' }, { type: 'tool_use', id: 't1', name: 'n', input: { a: [1] } }] }
  const token = { token: 'yes', logprob: -0.1 }
  const word = { choices: [{ message: { role: 'assistant', content: 'yes' }, logprobs: { content: [{ ...token, top_logprobs: [token, { token: 'no', logprob: -2 }] }] } }], usage: { prompt_tokens: 9, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 8 } } }

  it('is what the format has of it', () => {
    const more = { why: 'words', error: null }
    expect(through('model', { ...message, ...more, content: message.content.map((one) => ({ ...one, ...more })), usage: { ...message.usage, ...more } })).toEqual(message)
    expect(through('word', { ...word, ...more, prompt_logprobs: 'words', choices: [{ ...word.choices[0], ...more }] })).toEqual(word)
  })

  it.each<[string, unknown]>([
    ['an error', { type: 'error', error: { message: 'words' } }], ['an error of another format', { object: 'error', message: 'words', type: 'BadRequestError', code: 400 }], ['a complaint', { detail: 'words' }],
    ['words', 'words'], ['a list of them', ['words']], ['nothing', null], ['no more than its fields', {}], ['an answer with an error', { ...message, ...word, error: 'words' }], ['a part of another kind', { content: [{ type: 'words', words: 'words' }], choices: 'words' }],
  ])('is none of %s', (_what, said) => { for (const what of ['model', 'word'] as const) expect(through(what, said)).toBeNull() })
})

describe('a request, as the relay gets it', () => {
  it('names our model whatever was asked for, and nothing of whose it is', () => {
    const sent = modelRequest({ model: 'claude-opus', metadata: { user_id: 'device_1' }, messages: [{ role: 'user', content: 'hi' }], stream: true })
    expect(JSON.parse(sent!)).toEqual({ model: 'qwen/qwen4-35b-a3b', messages: [{ role: 'user', content: 'hi' }], stream: true })
  })

  // What Chief's sessions send (Claude Code 2.1.358, started as cli/src/chief/brain/session.ts does), of every kind of part there was.
  const cache_control = { type: 'ephemeral' }, tool = { name: 'mcp__chief__decide', description: 'D', input_schema: { type: 'object', properties: { agent: { type: 'string' },
    also: { type: 'array', items: { type: 'object', properties: { agent: { type: 'string' } }, required: ['agent'] } } }, required: ['agent'], additionalProperties: false } }
  const session = { max_tokens: 12_000, thinking: { type: 'enabled', budget_tokens: 4_000 }, stream: true, tools: [tool],
    system: [{ type: 'text', text: 'You are a test.', cache_control }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 'c2ln' }, { type: 'tool_use', id: 'toolu_1', name: 'mcp__chief__decide', input: { agent: 'a1', url: 'http://10.0.0.1/', $ref: 'x', also: [] } }] },
      { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [{ type: 'text', text: 'ok' }] }] },
      { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'c2ln' }, { type: 'thinking', thinking: 'unsigned' }, { type: 'text', text: 'Done.' }] },
      { role: 'user', content: [{ type: 'tool_result', content: 'no', is_error: true, tool_use_id: 'toolu_1' }, { type: 'text', text: 'again', cache_control }] },
    ] }
  const OURS = { model: 'qwen/qwen4-35b-a3b' }

  it('is what a session of Chief\'s sent, to the letter, and what Chief asks by itself', () => {
    expect(JSON.parse(modelRequest({ ...session, model: 'any', metadata: { user_id: 'device_1' } })!)).toEqual({ ...session, ...OURS })
    const plain = { max_tokens: 1_000, thinking: { type: 'disabled' }, temperature: 0.3, tool_choice: { type: 'none' }, system: 'S', stream: false, messages: [{ role: 'user', content: 'hi' }] }
    expect(JSON.parse(modelRequest(plain)!)).toEqual({ ...plain, ...OURS })
  })

  it('has, at any depth, only what is named of the format', () => {
    const order = { url: 'http://10.0.0.1/', mcp_servers: [{ url: 'http://10.0.0.1/' }], source: { type: 'url', url: 'http://10.0.0.1/' } }
    const more = { ...session, ...order, tools: [{ ...tool, ...order }], thinking: { ...session.thinking, ...order }, tool_choice: { type: 'tool', name: 'n', ...order }, output_config: { effort: 'low', ...order },
      system: session.system.map((part) => ({ ...part, ...order, cache_control: { ...cache_control, ...order } })),
      messages: session.messages.map(({ role, content }) => ({ role, ...order, content: content.map((part) => ({ ...part, ...order })) })) }
    expect(JSON.parse(modelRequest(more)!)).toEqual({ ...session, ...OURS, tool_choice: { type: 'tool', name: 'n' }, output_config: { effort: 'low' } })
    expect(JSON.parse(wordRequest({ messages: [{ role: 'user', content: 'hi', ...order }] })!).messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it.each<[string, Record<string, unknown>]>([
    ['a role that is a thing', { messages: [{ role: { url: 'x' }, content: 'hi' }] }],
    ['a role of another format', { messages: [{ role: 'developer', content: 'hi' }] }],
    ['a message with no words', { messages: [{ role: 'user' }] }],
    ['words that are none', { messages: [{ role: 'user', content: [{ type: 'text', text: { url: 'x' } }] }] }],
    ['a part whose kind is a list', { messages: [{ role: 'user', content: [{ type: ['text'], text: 'hi' }] }] }],
    ['a result within a result', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }] }] }],
    ['a part whose kind is a thing', { messages: [{ role: 'user', content: [{ type: { toString: 1, valueOf: 1 } }] }] }],
    ['a call that gives nothing', { messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'n' }] }] }],
    ['a tool of the server\'s to choose', { tool_choice: { type: 'web_search_20250305', name: 'web_search' } }],
    ['a way to think that is not one', { thinking: { type: 'http://10.0.0.1/' } }],
    ['a thing for a number', { max_tokens: { url: 'x' } }],
    ['less than nothing to answer with', { max_tokens: -1_000_000 }],
    ['a tool with no name', { tools: [{ input_schema: { type: 'object' } }] }],
    ['a tool whose form is elsewhere', { tools: [{ name: 'n', input_schema: { type: 'object', properties: { a: { $ref: 'http://10.0.0.1/a.json' } } } }] }],
    ['a tool whose form is in a file', { tools: [{ name: 'n', input_schema: { allOf: [{ $dynamicRef: 'file:///etc/passwd' }] } }] }],
    ['a tool whose form has an address of its own', { tools: [{ name: 'n', input_schema: { $id: 'http://10.0.0.1/', type: 'object' } }] }],
    ['a tool whose form has one by its older name', { tools: [{ name: 'n', input_schema: { properties: { a: { id: 'http://10.0.0.1/y', $ref: '#/foo' } } } }] }],
    ['a tool whose form is of rules elsewhere', { tools: [{ name: 'n', input_schema: { $schema: 'http://10.0.0.1/', type: 'object' } }] }],
  ])('is none with %s', (_what, over) => { expect(modelRequest({ messages: [{ role: 'user', content: 'hi' }], ...over })).toBeNull() })

  it('is none that is nested deeper than anything is that is said', () => {
    /** JSON of [levels] things within each other. */
    const deep = (levels: number): unknown => JSON.parse('{"a":'.repeat(levels) + '1' + '}'.repeat(levels))
    const says = (input: unknown) => modelRequest({ messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'n', input }] }] })
    const takes = (input_schema: unknown) => modelRequest({ messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'n', input_schema }] })
    for (const asked of [says, takes]) {
      expect(asked(deep(100))).not.toBeNull()
      expect(asked(deep(101))).toBeNull()
      expect(asked({ a: [[deep(100_000)]] })).toBeNull()
    }
  })

  // The model writes it, and at times not as a thing: refused, every later question of that conversation would be.
  it.each([[[]], [['a']], ['x'], [null], [1]])('has what the model gave a tool, whatever that was: %j', (input) => {
    const messages = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'n', input }] }]
    expect(JSON.parse(modelRequest({ messages })!).messages).toEqual(messages)
  })

  it('has a tool whose form points into itself', () => {
    const own = [{ name: 'n', input_schema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { a: { $ref: '#/$defs/a' }, id: { type: 'string' } }, $defs: { a: { type: 'string' } } } }]
    expect(JSON.parse(modelRequest({ messages: [{ role: 'user', content: 'hi' }], tools: own })!).tools).toEqual(own)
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
    for (const none of [undefined, 'hi', {}, [null], ['hi'], [{ role: { url: 'x' }, content: 'hi' }], [{ content: 'hi' }]]) expect(wordRequest({ messages: none })).toBeNull()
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
  const caller = (over: Partial<ServerResponse> = {}) => Object.assign(new EventEmitter(), { destroyed: false, writableFinished: false, req: { socket: Object.assign(new EventEmitter(), { destroyed: false }) }, ...over }) as unknown as ServerResponse & EventEmitter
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
    // One that stands behind another on its connection hears only of the connection's end.
    const behind = caller(), waits = openWait(behind, limits)
    behind.req.socket.emit('close')
    expect(waits.ended()).toBe('gone')
    const answered = caller({ writableFinished: true }), done = openWait(answered, limits)
    answered.emit('close')
    expect(done.signal.aborted).toBe(false)
  })

  it('leaves no timer and no listener once closed', () => {
    const one = caller(), before = vi.getTimerCount(), wait = openWait(one, limits)
    expect(vi.getTimerCount()).toBe(before + 2)
    wait.close()
    expect(vi.getTimerCount()).toBe(before)
    expect([one, one.req.socket].map((its) => its.listenerCount('close'))).toEqual([0, 0])
  })
})
