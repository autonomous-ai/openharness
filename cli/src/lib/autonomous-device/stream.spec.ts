import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AgentStreams, STREAM_MAX_PER_DEVICE } from './stream.js'
import { AutonomousDeviceRelay } from './relay.js'
import { AutonomousDeviceService, type AutonomousDeviceFrame } from './service.js'
import type { LiveEvent } from '../normalize.js'

const ALL = new Set(['tool', 'text', 'final'] as const)
const text = (content: string): LiveEvent => ({ type: 'text_delta', payload: { content } })
const toolStart: LiveEvent = { type: 'tool_start', payload: { id: 't1', tool: 'Bash', input: { command: 'ls -la' } } }
const toolEnd: LiveEvent = { type: 'tool_end', payload: { id: 't1', tool: 'Bash', output: 'secret listing', isError: false, summary: '', durationSeconds: 2 } }
const started: LiveEvent = { type: 'turn_started', payload: { userMessage: '' } }
const ended = (aborted?: boolean): LiveEvent => ({ type: 'turn_ended', payload: aborted ? { aborted } : {} })
// Every secret here is fake, joined at run time.
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

function hub() {
  const sent: Array<{ deviceId: string; frame: AutonomousDeviceFrame }> = []
  const streams = new AgentStreams({ machineId: 'machine', serverInstanceId: 'instance', send: (deviceId, frame) => sent.push({ deviceId, frame }) })
  const kinds = () => sent.map(s => s.frame.kind)
  const texts = () => sent.filter(s => s.frame.kind === 'stream.text').map(s => (s.frame.payload as { text: string }).text)
  return { streams, sent, kinds, texts }
}

/** Every string the streams hold, in bytes: the bound holds whatever their fields are called. */
function keptBytes(streams: AgentStreams): number {
  const walk = (value: unknown): number => {
    if (typeof value === 'string') return Buffer.byteLength(value)
    if (value instanceof Map) return [...value.values()].reduce((sum: number, item) => sum + walk(item), 0)
    if (value instanceof Set || Array.isArray(value)) return [...value].reduce((sum: number, item) => sum + walk(item), 0)
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) return walk(Object.values(value))
    return 0
  }
  return walk(Object.values(streams))
}

describe('AgentStreams', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('sends nothing for an agent nobody subscribed to', () => {
    const h = hub()
    h.streams.ingest('agent', [{ type: 'turn_started', payload: { userMessage: 'hi' } }, toolStart, text('a'), toolEnd, { type: 'turn_ended', payload: {} }])
    vi.advanceTimersByTime(1000)
    expect(h.sent).toEqual([])
  })

  it('streams tool calls without their output, coalesced text, then the whole final answer', () => {
    const h = hub()
    h.streams.ingest('agent', [{ type: 'turn_started', payload: { userMessage: 'hi' } }, text('Before subscribing. ')])
    const { subscriptionId } = h.streams.subscribe('dev', 'agent', 60, ALL)
    h.streams.ingest('agent', [toolStart, text('Hel'), text('lo ')])
    expect(h.kinds()).toEqual(['stream.text', 'stream.tool'])
    vi.advanceTimersByTime(250)
    h.streams.ingest('agent', [toolEnd, { type: 'turn_ended', payload: {} }])
    expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([
      // The tool ends the block written before it: the break between the two blocks goes first.
      ['stream.text', { text: '\n\n' }],
      ['stream.tool', { phase: 'start', toolUseId: 't1', tool: 'Bash', input: '{"command":"ls -la"}' }],
      ['stream.text', { text: 'Hello ' }],
      ['stream.tool', { phase: 'end', toolUseId: 't1', tool: 'Bash', isError: false, durationSeconds: 2 }],
      // A mid-turn subscriber still gets the complete answer, including text written before it joined.
      ['stream.final', { text: 'Before subscribing. \n\nHello' }],
    ])
    expect(JSON.stringify(h.sent)).not.toContain('secret listing')
    expect(h.sent.every(s => s.deviceId === 'dev' && s.frame.subscriptionId === subscriptionId)).toBe(true)
    expect(h.sent.map(s => s.frame.seq)).toEqual([1, 2, 3, 4, 5])
  })

  it('flushes pending text before a tool card so the order on the device matches the turn', () => {
    const h = hub()
    h.streams.subscribe('dev', 'agent', 60, ALL)
    h.streams.ingest('agent', [text('Let me look.'), toolStart])
    expect(h.kinds()).toEqual(['stream.text', 'stream.tool'])
  })

  it('honours include', () => {
    const h = hub()
    h.streams.subscribe('dev', 'agent', 60, new Set(['final'] as const))
    h.streams.ingest('agent', [{ type: 'turn_started', payload: { userMessage: '' } }, toolStart, text('x'), { type: 'turn_ended', payload: { aborted: true } }])
    vi.advanceTimersByTime(1000)
    expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([['stream.final', { aborted: true }]])
  })

  it('expires on the daemon clock: pending text is delivered, then stream.end, then silence', () => {
    const h = hub()
    h.streams.subscribe('dev', 'agent', 5, ALL)
    vi.advanceTimersByTime(4900)
    h.streams.ingest('agent', [started, text('last words ')])
    vi.advanceTimersByTime(100)
    expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([['stream.text', { text: 'last words ' }], ['stream.end', { reason: 'expired' }]])
    h.streams.ingest('agent', [toolStart, text('late'), { type: 'turn_ended', payload: {} }])
    vi.advanceTimersByTime(1000)
    expect(h.sent).toHaveLength(2)
    expect(h.streams.count()).toBe(0)
  })

  it('replaces a subscription to the same agent and caps distinct agents per device', () => {
    const h = hub()
    const first = h.streams.subscribe('dev', 'a1', 60, ALL)
    const second = h.streams.subscribe('dev', 'a1', 60, ALL)
    expect(h.sent.map(s => [s.frame.subscriptionId, s.frame.kind, s.frame.payload])).toEqual([[first.subscriptionId, 'stream.end', { reason: 'replaced' }]])
    expect(second.subscriptionId).not.toBe(first.subscriptionId)
    for (let i = 1; i < STREAM_MAX_PER_DEVICE; i++) h.streams.subscribe('dev', `other-${i}`, 60, ALL)
    expect(() => h.streams.subscribe('dev', 'one-too-many', 60, ALL)).toThrow(expect.objectContaining({ code: 'SUBSCRIPTION_LIMIT' }))
    // The cap is per device.
    expect(() => h.streams.subscribe('dev2', 'one-too-many', 60, ALL)).not.toThrow()
  })

  it('only the owner can unsubscribe; dropping a device ends silently', () => {
    const h = hub()
    const { subscriptionId } = h.streams.subscribe('dev', 'agent', 60, ALL)
    expect(h.streams.unsubscribe('intruder', subscriptionId)).toBe(false)
    expect(h.streams.unsubscribe('dev', subscriptionId)).toBe(true)
    expect(h.streams.unsubscribe('dev', subscriptionId)).toBe(false)
    expect(h.kinds()).toEqual(['stream.end'])
    h.streams.subscribe('dev', 'agent', 60, ALL)
    h.streams.ingest('agent', [text('queued')])
    h.streams.dropDevice('dev')
    vi.advanceTimersByTime(1000)
    expect(h.kinds()).toEqual(['stream.end'])
  })

  it('bounds the final answer and tool input sizes', () => {
    const h = hub()
    h.streams.subscribe('dev', 'agent', 60, new Set(['tool', 'final'] as const))
    h.streams.ingest('agent', [{ type: 'tool_start', payload: { id: 't', tool: 'Write', input: { content: 'é'.repeat(5000) } } },
      { type: 'turn_started', payload: { userMessage: '' } }, text('é'.repeat(20000)), { type: 'turn_ended', payload: {} }])
    const [tool, final] = h.sent.map(s => s.frame.payload as Record<string, unknown>)
    expect(Buffer.byteLength(tool.input as string)).toBeLessThanOrEqual(1024)
    expect(Buffer.byteLength(final.text as string)).toBeLessThanOrEqual(16384)
    expect(final.text as string).not.toContain('�')
    expect(final.truncated).toBe(true)
  })

  describe('the live text, masked', () => {
    it('a key streamed across deltas never shows in part, and the frames joined equal the final masked text', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      const said = `Your key is ${KEY} and it works.`
      h.streams.ingest('agent', [started])
      for (let i = 0; i < said.length; i += 5) {
        h.streams.ingest('agent', [text(said.slice(i, i + 5))])
        vi.advanceTimersByTime(250)
      }
      h.streams.ingest('agent', [ended()])
      expect(h.texts().some(t => leaks(t, KEY))).toBe(false)
      expect(h.texts().join('')).toBe('Your key is [secret] and it works.')
    })

    it('a subscriber joining mid-key sends no fragment and nothing before its baseline', () => {
      const h = hub()
      h.streams.ingest('agent', [started, text(`Before. Use ${KEY.slice(0, 7)}`)])
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [text(`${KEY.slice(7)} then go`)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [text(' on.'), ended()])
      expect(h.texts().some(t => leaks(t, KEY))).toBe(false)
      expect(h.texts().join('')).toBe(' then go on.')
    })

    it('a PEM key streamed line by line sends no fragment', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      const body = [fake('MIIEpAIBAAKCAQEA', 'q7Rz'.repeat(12)), fake('Zx9/', 'Lm3+'.repeat(15))]
      const said = ['Here it is:', fake('-----BEGIN RSA ', 'PRIVATE KEY-----'), ...body, fake('-----END RSA ', 'PRIVATE KEY-----'), 'Done.'].join('\n')
      h.streams.ingest('agent', [started])
      // Each line in two halves, a flush after each: the BEGIN line is seen unfinished.
      for (const line of said.split(/(?<=\n)/)) {
        for (const half of [line.slice(0, line.length >> 1), line.slice(line.length >> 1)]) {
          h.streams.ingest('agent', [text(half)])
          vi.advanceTimersByTime(250)
        }
      }
      h.streams.ingest('agent', [ended()])
      expect(h.texts().some(t => body.some(line => leaks(t, line)))).toBe(false)
      expect(h.texts().join('')).toBe('Here it is:\n[secret]\nDone.')
    })

    it('past 16 KB a key across the window\'s start shows no fragment, and streaming goes on', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started])
      // A key every 41 characters: wherever a window starts, one is close by. 40 KB is past any window's cap.
      const part = `word ${KEY} `.repeat(10)
      let parts = 0
      for (; parts * part.length < 40_000; parts++) {
        h.streams.ingest('agent', [text(part)])
        vi.advanceTimersByTime(250)
      }
      h.streams.ingest('agent', [text('the end.'), ended()])
      expect(h.texts().some(t => leaks(t, KEY))).toBe(false)
      expect(h.texts().join('')).toBe('word [secret] '.repeat(10 * parts) + 'the end.')
    })

    it('a stream that pauses mid-key past 250 ms and then ends sends no fragment, and the frames joined equal the final masked text', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text(`Use ${KEY.slice(0, 7)}`)])
      vi.advanceTimersByTime(1000)
      h.streams.ingest('agent', [text(`${KEY.slice(7)} now.`), ended()])
      expect(h.texts().some(t => leaks(t, KEY))).toBe(false)
      expect(h.texts().join('')).toBe('Use [secret] now.')
    })

    it('a subscription that expires mid-key sends no fragment', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 5, ALL)
      h.streams.ingest('agent', [started])
      vi.advanceTimersByTime(4900)
      h.streams.ingest('agent', [text(`Use ${KEY.slice(0, 7)}`)])
      vi.advanceTimersByTime(100)
      h.streams.ingest('agent', [text(`${KEY.slice(7)} now.`), ended()])
      expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([['stream.text', { text: 'Use ' }], ['stream.end', { reason: 'expired' }]])
    })

    it('an aborted turn mid-key sends no fragment', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text(`Use ${KEY.slice(0, 7)}`), ended(true)])
      expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([['stream.text', { text: 'Use ' }], ['stream.final', { aborted: true }]])
    })

    it('the kept text stays bounded', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 300, ALL)
      // A 200 KB turn keeps the final's head (16 KB) and the window, its masked copy and what was sent of it (16 KB each).
      h.streams.ingest('agent', [started])
      for (let i = 0; i < 200; i++) {
        h.streams.ingest('agent', [text(`line ${i} ${'word '.repeat(203)}\n`)])
        vi.advanceTimersByTime(250)
      }
      expect(keptBytes(h.streams)).toBeLessThan(4 * (16384 + 1024))
      // With no white space the window cannot slide: it stops taking text at its cap (32 KB), its masked copy too.
      h.streams.ingest('agent', [started])
      for (let i = 0; i < 200; i++) {
        h.streams.ingest('agent', [text('x'.repeat(1024))])
        vi.advanceTimersByTime(250)
      }
      expect(keptBytes(h.streams)).toBeLessThan(16384 + 2 * 32768 + 1024)
    })

    it('a tool start sends the last word before the tool card, the block ended', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text('Let me look'), toolStart])
      expect(h.sent.map(s => [s.frame.kind, s.frame.payload])).toEqual([
        ['stream.text', { text: 'Let me look\n\n' }],
        ['stream.tool', { phase: 'start', toolUseId: 't1', tool: 'Bash', input: '{"command":"ls -la"}' }],
      ])
    })

    it('two tools in a row with no text between add one break', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, new Set(['text', 'final'] as const))
      h.streams.ingest('agent', [started, text('Look.'), toolStart, toolEnd, toolStart, text('Done.'), ended()])
      expect(h.texts().join('')).toBe('Look.\n\nDone.')
      expect(h.sent.at(-1)!.frame.payload).toEqual({ text: 'Look.\n\nDone.' })
    })
  })

  describe('a tool between two blocks of text', () => {
    const AWS_ID = fake('AKIA', 'F4KEK3Y0EXAMPL3Z')
    const OTHER_AWS_ID = fake('AKIA', '0THERK3Y0EXAMPL9')
    const AWS_SECRET = fake('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYF4KEK3Y9Ab')
    /** Each device's text frames, and its final. */
    const frames = (h: ReturnType<typeof hub>, deviceId: string) => {
      const mine = h.sent.filter(s => s.deviceId === deviceId)
      return {
        texts: mine.filter(s => s.frame.kind === 'stream.text').map(s => (s.frame.payload as { text: string }).text),
        final: (mine.find(s => s.frame.kind === 'stream.final')?.frame.payload as { text: string } | undefined)?.text,
      }
    }

    it.each([
      ['an AWS key id', `The id is ${AWS_ID}`, 'Next I will check.', 'The id is [secret]\n\nNext I will check.', AWS_ID],
      ['an AWS secret and a full stop', `The secret is ${AWS_SECRET}.`, 'Now it runs.', 'The secret is [secret].\n\nNow it runs.', AWS_SECRET],
    ])('%s ending the block before a tool is masked, live and in the final', (_name, before, after, said, key) => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text(before), toolStart, text(after)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [ended()])
      const { texts, final } = frames(h, 'dev')
      expect(texts.some(t => leaks(t, key))).toBe(false)
      expect(texts.join('')).toBe(said)
      expect(final).toBe(said)
    })

    it('an AWS key ending the block before a tool and one starting the block after it never show, to either of two devices', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.subscribe('dev2', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text(`First ${AWS_ID}`), toolStart, toolEnd, text(`${OTHER_AWS_ID} is the other one.`)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [ended()])
      for (const device of ['dev', 'dev2']) {
        const { texts, final } = frames(h, device)
        expect([...texts, final].some(t => leaks(t ?? '', AWS_ID) || leaks(t ?? '', OTHER_AWS_ID))).toBe(false)
        expect(texts.join('')).toBe('First [secret]\n\n[secret] is the other one.')
        expect(final).toBe('First [secret]\n\n[secret] is the other one.')
      }
    })

    it.each([
      ['a JWT\'s first part', 'Token: eyJhbGciOiJIUzI1NiJ9.', 'eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl is it.'],
      ['a short bearer token', 'Send Bearer abc123def456.', '7890XYZabcdef next.'],
      ['a URL\'s user', 'Use postgres://admin:', 's3cr3tpass@db now.'],
    ])('a block ending in %s before a tool sends nothing the final hides, and the stream goes on', (_name, before, after) => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [started, text(before), toolStart, text(after)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [ended()])
      const { texts, final } = frames(h, 'dev')
      expect(texts.join('')).toBe(final)
      expect(final!.endsWith(after)).toBe(true)
    })
  })

  describe('a long block and an unseen turn start', () => {
    it('one block past the window\'s cap still streams, and the text after a tool goes on', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      // 40 KB in one delta, past the 32 KB a window takes, with a key every 41 characters.
      const block = `word ${KEY} `.repeat(1000)
      h.streams.ingest('agent', [started, text(block)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [toolStart, text('Then more words.'), ended()])
      expect(h.texts().some(t => leaks(t, KEY))).toBe(false)
      expect(h.texts().join('')).toBe(`${'word [secret] '.repeat(1000)}\n\nThen more words.`)
    })

    it('a window started without turn_started sends nothing of its first word, and the final drops it', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      // The service started mid-turn, mid-key: what came before is unknown.
      h.streams.ingest('agent', [text(`${KEY.slice(7)} then go`)])
      vi.advanceTimersByTime(250)
      h.streams.ingest('agent', [text(' on.'), ended()])
      expect(h.sent.some(s => leaks(JSON.stringify(s.frame.payload), KEY))).toBe(false)
      expect(h.texts().join('')).toBe(' then go on.')
      expect(h.sent.at(-1)!.frame.payload).toEqual({ text: 'then go on.' })
    })

    it('a window started without turn_started inside a private key sends none of its lines', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      // The service started mid-turn, inside a private key: the lines before its END match no shape.
      const body = [fake('MIIEpAIBAAKCAQEA', 'q7Rz'.repeat(12)), fake('Zx9/', 'Lm3+'.repeat(15)), fake('Pq8=', 'Wn4k'.repeat(15))]
      for (const line of body) {
        h.streams.ingest('agent', [text(`${line}\n`)])
        vi.advanceTimersByTime(250)
      }
      h.streams.ingest('agent', [text(fake('-----END RSA ', 'PRIVATE KEY-----\nDone now.')), ended()])
      expect(h.sent.some(s => body.some(line => leaks(JSON.stringify(s.frame.payload), line)))).toBe(false)
      expect(h.sent.at(-1)!.frame.payload).toEqual({ text: 'Done now.' })
    })
  })

  describe('the final and tool input, masked', () => {
    it('stream.final masks a key', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, new Set(['final'] as const))
      h.streams.ingest('agent', [started, text(`Your key is ${KEY} now.`), ended()])
      expect(h.sent.map(s => s.frame.payload)).toEqual([{ text: 'Your key is [secret] now.' }])
    })

    it('a final past 16 KB ending mid-key shows no fragment and says truncated', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, new Set(['final'] as const))
      // The kept head ends 13 characters into the key.
      h.streams.ingest('agent', [started, text('word '.repeat(3275)), text(`${KEY} and more.`), ended()])
      const [final] = h.sent.map(s => s.frame.payload as { text: string; truncated?: boolean })
      expect(leaks(final.text, KEY)).toBe(false)
      expect(final.text.startsWith('word word')).toBe(true)
      expect(final.truncated).toBe(true)
    })

    it('a tool input with a key across 1024 B shows no fragment', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      // `{"command":"` is 12 bytes: the key runs from byte 1012 across the 1024 B cut.
      h.streams.ingest('agent', [{ type: 'tool_start', payload: { id: 't', tool: 'Bash', input: { command: `${'echo '.repeat(200)}${KEY}` } } }])
      const input = (h.sent[0].frame.payload as { input: string }).input
      expect(leaks(input, KEY)).toBe(false)
      expect(input.endsWith('[secret]"}')).toBe(true)
    })

    it('a key in a nested tool input value is masked', () => {
      const h = hub()
      h.streams.subscribe('dev', 'agent', 60, ALL)
      h.streams.ingest('agent', [
        { type: 'tool_start', payload: { id: 't', tool: 'MultiEdit', input: { edits: [{ new_string: `token ${KEY}` }] } } },
        { type: 'tool_start', payload: { id: 'u', tool: 'Shell', input: `curl -H ${KEY}` } },
      ])
      expect(h.sent.map(s => (s.frame.payload as { input: string }).input)).toEqual(['{"edits":[{"new_string":"token [secret]"}]}', 'curl -H [secret]'])
    })
  })
})

describe('agent.subscribe over the device RPC', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function fixture() {
    const identities: Record<string, string> = { a: 'device-a', b: 'device-b' }
    const send = vi.fn()
    const crypto = { sessionRole: () => 'device' as const, sessionIdentity: (c: string) => identities[c] ?? null,
      unwrapDown: (_c: string, frame: Record<string, unknown>) => ({ ...frame, payload: (frame.payload as { __e2e: unknown }).__e2e }),
      wrapTarget: (_c: string, type: string, payload: Record<string, unknown>) => ({ type, payload: { __e2e: payload } }) }
    let relay: AutonomousDeviceRelay | undefined
    const service = new AutonomousDeviceService({ machineId: 'machine', agents: () => [{ agentId: 'agent', name: 'Agent', engine: 'codex', state: 'idle' }],
      submit: vi.fn(), cancelDelivery: () => true, stop: async () => true, answer: async () => true, recent: () => [],
      emit: (frame, deviceId) => relay?.emit(frame, deviceId) })
    relay = new AutonomousDeviceRelay(crypto, send, service, 'machine')
    const request = async (conn: string, payload: Record<string, unknown>) => {
      const requestId = randomUUID()
      await relay!.handle(conn, { type: 'autonomous_device_request', payload: { __e2e: { requestId, ...payload } } })
      return send.mock.calls.map(([, f]) => (f as { payload: { __e2e: Record<string, unknown> } }).payload.__e2e).find(r => r.requestId === requestId)!
    }
    const streamFrames = (conn: string) => send.mock.calls.filter(([c, f]) => c === conn && typeof (f as { payload: { __e2e: { kind?: string } } }).payload.__e2e.kind === 'string'
      && (f as { payload: { __e2e: { kind: string } } }).payload.__e2e.kind.startsWith('stream.')).map(([, f]) => (f as { payload: { __e2e: AutonomousDeviceFrame } }).payload.__e2e)
    return { relay, service, request, streamFrames, send }
  }
  const target = { machineId: 'machine', agentId: 'agent' }

  it('advertises the capability and validates the request strictly', async () => {
    const f = fixture()
    const hello = await f.request('a', { type: 'hello', proto: 1 })
    expect(hello.capabilities).toEqual(expect.arrayContaining(['agent.subscribe', 'agent.unsubscribe']))
    expect((await f.request('a', { type: 'agent.subscribe', ...target, ttlSec: 301 })).error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await f.request('a', { type: 'agent.subscribe', ...target, ttlSec: 1.5 })).error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await f.request('a', { type: 'agent.subscribe', ...target, include: ['text', 'text'] })).error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await f.request('a', { type: 'agent.subscribe', ...target, include: ['thinking'] })).error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await f.request('a', { type: 'agent.subscribe', ...target, extra: 1 })).error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect((await f.request('a', { type: 'agent.subscribe', machineId: 'elsewhere', agentId: 'agent' })).error).toMatchObject({ code: 'MACHINE_MISMATCH' })
    expect((await f.request('a', { type: 'agent.subscribe', machineId: 'machine', agentId: 'ghost' })).error).toMatchObject({ code: 'AGENT_NOT_FOUND' })
    const ok = await f.request('a', { type: 'agent.subscribe', ...target })
    expect(ok).toMatchObject({ type: 'agent.subscribe_result', agentId: 'agent', include: ['tool', 'text', 'final'], ttlMs: 60_000 })
  })

  it('streams to the subscribing device only, and keeps stream frames out of the replay log', async () => {
    const f = fixture()
    await f.request('a', { type: 'hello', proto: 1 }); await f.request('b', { type: 'hello', proto: 1 })
    const sub = await f.request('a', { type: 'agent.subscribe', ...target, ttlSec: 10 })
    f.service.stream('agent', [toolStart])
    expect(f.streamFrames('a')).toMatchObject([{ kind: 'stream.tool', subscriptionId: sub.subscriptionId }])
    expect(f.streamFrames('b')).toEqual([])
    const resumed = await f.request('a', { type: 'hello', proto: 1, resume: { serverInstanceId: f.service.serverInstanceId, cursor: 0 } })
    expect(resumed).toMatchObject({ resumed: true, cursor: 0 })
    expect(f.streamFrames('a')).toHaveLength(1)
  })

  it('ends when the time runs out, on unsubscribe, and when the last link closes', async () => {
    const f = fixture()
    await f.request('a', { type: 'hello', proto: 1 })
    const sub = await f.request('a', { type: 'agent.subscribe', ...target, ttlSec: 2 })
    vi.advanceTimersByTime(2000)
    f.service.stream('agent', [toolStart])
    expect(f.streamFrames('a').map(e => e.kind)).toEqual(['stream.end'])
    expect(await f.request('a', { type: 'agent.unsubscribe', subscriptionId: sub.subscriptionId })).toMatchObject({ unsubscribed: false })

    const again = await f.request('a', { type: 'agent.subscribe', ...target })
    expect(await f.request('a', { type: 'agent.unsubscribe', subscriptionId: again.subscriptionId })).toMatchObject({ unsubscribed: true })

    await f.request('a', { type: 'agent.subscribe', ...target })
    f.relay.drop('a')
    f.service.stream('agent', [toolStart])
    expect(f.streamFrames('a').map(e => e.kind)).toEqual(['stream.end', 'stream.end'])
  })

  it('ends a revoked device\'s subscriptions', async () => {
    const f = fixture()
    await f.request('a', { type: 'hello', proto: 1 })
    await f.request('a', { type: 'agent.subscribe', ...target })
    f.relay.revoke('device-a')
    f.service.stream('agent', [toolStart])
    expect(f.streamFrames('a')).toEqual([])
  })
})
