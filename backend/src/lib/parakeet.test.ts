import { EventEmitter } from 'node:events'
import * as grpc from '@grpc/grpc-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createParakeet, parakeetFallback, parakeetModel } from './parakeet.js'
import { loadRivaAsr } from './rivaAsr.js'
import { wavFile } from './wav.test-support.js'

const env = vi.hoisted(() => ({ NVIDIA_API_KEY: undefined as string | undefined }))
vi.mock('../config/env.js', () => ({ env }))

// The real service everywhere, so a test can swap in its own client for one call (what NVIDIA cannot be made to send).
vi.mock('./rivaAsr.js', async (importActual) => {
  const actual = await importActual<typeof import('./rivaAsr.js')>()
  return { loadRivaAsr: vi.fn(actual.loadRivaAsr) }
})

// #5574: the client is tested against a real gRPC server on localhost that serves the vendored Riva service, so the
// request is checked as NVIDIA would receive it. It never calls NVIDIA. It serves both calls, as each NVIDIA function
// serves only one: the vi function StreamingRecognize, the European one unary Recognize (the real calls of 12-17).

interface Seen {
  request: { config: Record<string, unknown>; audio: Uint8Array }
  metadata: grpc.Metadata
}
type Answer = (call: grpc.ServerUnaryCall<Seen['request'], unknown>, done: grpc.sendUnaryData<unknown>) => void

interface StreamRequest {
  streaming_request: string
  streaming_config?: { config: Record<string, unknown>; interim_results: boolean }
  audio_content?: Uint8Array
}
type StreamCall = grpc.ServerDuplexStream<StreamRequest, unknown>
interface StreamSeen { requests: StreamRequest[]; metadata: grpc.Metadata; cancelled: boolean }
/** Called once the client has sent all it has. */
type StreamAnswer = (call: StreamCall) => void

const seen: Seen[] = []
const streamSeen: StreamSeen[] = []
let answer: Answer
let streamAnswer: StreamAnswer
let server: grpc.Server
let address: string

const final = (transcript: string) => ({ alternatives: [{ transcript }], is_final: true })

beforeAll(async () => {
  server = new grpc.Server()
  server.addService(loadRivaAsr().service, {
    Recognize: (call: grpc.ServerUnaryCall<Seen['request'], unknown>, done: grpc.sendUnaryData<unknown>) => {
      seen.push({ request: call.request, metadata: call.metadata })
      answer(call, done)
    },
    StreamingRecognize: (call: StreamCall) => {
      const stream: StreamSeen = { requests: [], metadata: call.metadata, cancelled: false }
      streamSeen.push(stream)
      call.on('cancelled', () => { stream.cancelled = true })
      call.on('data', (request: StreamRequest) => stream.requests.push(request))
      call.on('end', () => streamAnswer(call))
    },
  })
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, bound) => (error ? reject(error) : resolve(bound))),
  )
  address = `127.0.0.1:${port}`
})

afterAll(() => server.forceShutdown())

beforeEach(() => {
  env.NVIDIA_API_KEY = 'test-nvidia-key'
  seen.length = 0
  streamSeen.length = 0
  answer = (_call, done) => done(null, { results: [] })
  streamAnswer = (call) => call.end()
})

const local = (deadlineMs = 10_000, deadlineMsPerSecond = 0) =>
  createParakeet({ address, credentials: () => grpc.credentials.createInsecure(), deadlineMs, deadlineMsPerSecond })

describe('the Parakeet client', () => {
  it('has a row for vi, by streaming with vi-VN, and for en, de, fr, es and it, unary with short codes; none for ja', async () => {
    // #5574, the real calls of 12-17: the vi function serves only StreamingRecognize, and takes vi-VN, not vi. The
    // European one serves only unary Recognize, and refuses en-US: its codes are the short ones.
    const european = (languageCode: string) =>
      ({ model: 'parakeet-tdt-0.6b', functionId: '2b940e91-a70e-4483-a958-d50408b96589', languageCode, call: 'unary' })
    const rows = Object.fromEntries(['vi', 'en', 'de', 'fr', 'es', 'it', 'ja', 'constructor'].map((lang) => [lang, parakeetModel(lang)]))
    expect(rows).toStrictEqual({
      vi: { model: 'parakeet-ctc-0.6b-vi', functionId: 'f3dff2bb-99f9-403d-a5f1-f574a757deb0', languageCode: 'vi-VN', call: 'streaming' },
      en: european('en'),
      de: european('de'),
      fr: european('fr'),
      es: european('es'),
      it: european('it'),
      ja: undefined,
      constructor: undefined,
    })
    // No row, no call.
    expect(await local()(wavFile(), 'ja')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    expect(seen).toEqual([])
    expect(streamSeen).toEqual([])
  })

  it('sends vi by StreamingRecognize: the config with vi-VN and the WAV\'s rate first, then all its PCM in bounded chunks', async () => {
    streamAnswer = (call) => {
      call.write({ results: [final(' xin chào ')] })
      call.end()
    }
    // The longest clip the route lets through: 60 s at 16 kHz, 1.92 MB of PCM, goes up as 59 messages of 32 KB.
    const audio = wavFile({ seconds: 60 })
    const pcm = audio.subarray(44)
    expect(await local()(audio, 'vi')).toStrictEqual({ transcript: 'xin chào', outcome: 'text', ms: expect.any(Number) })
    expect(seen).toEqual([])
    expect(streamSeen).toHaveLength(1)
    const [config, ...chunks] = streamSeen[0]!.requests
    expect(config!.streaming_request).toBe('streaming_config')
    expect(config!.streaming_config!.interim_results).toBe(false)
    expect(config!.streaming_config!.config).toMatchObject({ encoding: 'LINEAR_PCM', sample_rate_hertz: 16_000, language_code: 'vi-VN',
      max_alternatives: 1, enable_automatic_punctuation: true, audio_channel_count: 1 })
    expect(chunks.map((chunk) => chunk.streaming_request)).toEqual(chunks.map(() => 'audio_content'))
    expect(chunks).toHaveLength(Math.ceil(pcm.length / (32 * 1024)))
    for (const chunk of chunks) expect(chunk.audio_content!.length).toBeLessThanOrEqual(32 * 1024)
    expect(Buffer.concat(chunks.map((chunk) => chunk.audio_content!))).toEqual(pcm)
    expect(streamSeen[0]!.metadata.get('function-id')).toEqual(['f3dff2bb-99f9-403d-a5f1-f574a757deb0'])
    expect(streamSeen[0]!.metadata.get('authorization')).toEqual(['Bearer test-nvidia-key'])
  })

  it('streaming: sends the WAV\'s own rate', async () => {
    expect((await local()(wavFile({ rate: 22_050 }), 'vi')).outcome).toBe('empty')
    expect(streamSeen[0]!.requests[0]!.streaming_config!.config).toMatchObject({ sample_rate_hertz: 22_050 })
  })

  it('sends en by unary Recognize to the European model, with en, not en-US', async () => {
    answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: ' hello there ' }] }] })
    const audio = wavFile({ rate: 22_050 })
    expect(await local()(audio, 'en')).toStrictEqual({ transcript: 'hello there', outcome: 'text', ms: expect.any(Number) })
    expect(streamSeen).toEqual([])
    expect(seen).toHaveLength(1)
    expect(seen[0]!.request.config).toMatchObject({ encoding: 'LINEAR_PCM', sample_rate_hertz: 22_050, language_code: 'en',
      max_alternatives: 1, enable_automatic_punctuation: true, audio_channel_count: 1 })
    expect(Buffer.from(seen[0]!.request.audio)).toEqual(audio.subarray(44))
    expect(seen[0]!.metadata.get('function-id')).toEqual(['2b940e91-a70e-4483-a958-d50408b96589'])
    expect(seen[0]!.metadata.get('authorization')).toEqual(['Bearer test-nvidia-key'])
  })

  it('makes one client for both calls', async () => {
    const Real = loadRivaAsr()
    const loads = vi.mocked(loadRivaAsr).mock.calls.length
    let made = 0
    vi.mocked(loadRivaAsr).mockImplementationOnce(() => class extends Real {
      constructor(...args: ConstructorParameters<typeof Real>) {
        super(...args)
        made++
      }
    } as typeof Real)
    const parakeet = local()
    expect((await parakeet(wavFile(), 'vi')).outcome).toBe('empty')
    expect((await parakeet(wavFile(), 'en')).outcome).toBe('empty')
    expect([made, vi.mocked(loadRivaAsr).mock.calls.length - loads]).toEqual([1, 1])
    expect([seen.length, streamSeen.length]).toEqual([1, 1])
  })

  it('streaming: joins the words of every final result, and drops the interim ones', async () => {
    streamAnswer = (call) => {
      call.write({ results: [{ alternatives: [{ transcript: 'xin' }], is_final: false }] })
      call.write({ results: [final(' xin chào '), final('  '), { alternatives: [], is_final: true }] })
      call.write({ results: [{ alternatives: [{ transcript: 'các' }], is_final: false }] })
      call.write({ results: [final('các bạn')] })
      call.end()
    }
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: 'xin chào các bạn', outcome: 'text', ms: expect.any(Number) })
  })

  it('streaming: no final words is empty', async () => {
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
    streamAnswer = (call) => {
      call.write({ results: [final('  ')] })
      call.write({ results: [{ alternatives: [{ transcript: 'xin' }], is_final: false }] })
      call.end()
    }
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
    expect([seen.length, streamSeen.length]).toEqual([0, 2])
  })

  it('streaming: past its deadline is timeout, and the call is cancelled', async () => {
    streamAnswer = () => {}
    expect(await local(50)(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(streamSeen).toHaveLength(1)
    await vi.waitFor(() => expect(streamSeen[0]!.cancelled).toBe(true))
  })

  it('streaming: a gRPC error is failed with its status name, and nothing of its details', async () => {
    for (const status of ['INVALID_ARGUMENT', 'UNAUTHENTICATED'] as const) {
      streamAnswer = (call) => {
        call.write({ results: [final('xin chào')] })
        call.emit('error', { code: grpc.status[status], details: 'Bearer test-nvidia-key xin chào' })
      }
      const result = await local()(wavFile(), 'vi')
      expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status })
      expect(JSON.stringify(result)).not.toContain('test-nvidia-key')
      expect(JSON.stringify(result)).not.toContain('xin')
    }
  })

  it('streaming: an answer it cannot read is failed with RESPONSE, cancels the call, and does not throw', async () => {
    // The protos fill every field, so only a client of the test's own can answer with a result that has none.
    for (const response of [{ results: null }, { results: [{ alternatives: null, is_final: true }] }]) {
      const cancel = vi.fn()
      vi.mocked(loadRivaAsr).mockImplementationOnce(() => class {
        StreamingRecognize() {
          const call = Object.assign(new EventEmitter(), {
            write: () => true,
            cancel,
            end: () => setImmediate(() => {
              call.emit('data', response)
              call.emit('end')
            }),
          })
          return call
        }
      } as unknown as ReturnType<typeof loadRivaAsr>)
      expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
      expect(cancel).toHaveBeenCalled()
    }
  })

  it('unary: joins the words of every result', async () => {
    // A long clip comes back as one result per pause; one with no words, or none at all, adds no space.
    answer = (_call, done) => done(null, { results: [
      { alternatives: [{ transcript: ' xin chào ' }] },
      { alternatives: [{ transcript: '  ' }] },
      { alternatives: [] },
      { alternatives: [{ transcript: 'các bạn' }] },
    ] })
    expect(await local()(wavFile(), 'en')).toStrictEqual({ transcript: 'xin chào các bạn', outcome: 'text', ms: expect.any(Number) })
  })

  it('unary: no words is empty', async () => {
    answer = (_call, done) => done(null, { results: [] })
    expect(await local()(wavFile(), 'en')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
    answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: '  ' }] }] })
    expect(await local()(wavFile(), 'en')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('unary: past its deadline is timeout', async () => {
    answer = () => {}
    expect(await local(50)(wavFile(), 'en')).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(seen).toHaveLength(1)
  })

  it('both calls: the deadline grows with the clip', async () => {
    // #5574: NVIDIA's vi stream took 7.7 s for a 56 s clip, past a fixed 5 s. Here an answer 300 ms late misses a
    // 0.5 s clip's 100 ms and makes a 10 s clip's 1.05 s.
    const late = 300
    streamAnswer = (call) => setTimeout(() => {
      if (call.cancelled) return
      call.write({ results: [final('xin chào')] })
      call.end()
    }, late)
    answer = (call, done) => setTimeout(() => {
      if (!call.cancelled) done(null, { results: [{ alternatives: [{ transcript: 'hello' }] }] })
    }, late)
    for (const lang of ['vi', 'en']) {
      expect((await local(50, 100)(wavFile({ seconds: 0.5 }), lang)).outcome).toBe('timeout')
      expect((await local(50, 100)(wavFile({ seconds: 10 }), lang)).outcome).toBe('text')
    }
    expect([seen.length, streamSeen.length]).toEqual([2, 2])
  })

  it('unary: a gRPC error is failed with its status name, and nothing of its details', async () => {
    for (const status of ['NOT_FOUND', 'UNAUTHENTICATED'] as const) {
      answer = (_call, done) => done({ code: grpc.status[status], details: 'Bearer test-nvidia-key xin chào' })
      const result = await local()(wavFile(), 'en')
      expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status })
      expect(JSON.stringify(result)).not.toContain('test-nvidia-key')
      expect(JSON.stringify(result)).not.toContain('xin')
    }
  })

  it('nobody listening is failed, UNAVAILABLE, and does not throw', async () => {
    const nobody = createParakeet({ address: '127.0.0.1:1', credentials: () => grpc.credentials.createInsecure(),
      deadlineMs: 10_000, deadlineMsPerSecond: 0 })
    for (const lang of ['vi', 'en']) {
      expect(await nobody(wavFile(), lang)).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'UNAVAILABLE' })
    }
  })

  it('a client it cannot make is failed with CLIENT, and does not throw', async () => {
    // As when the protos are missing from the build: the route must get an answer, not an exception.
    const broken = createParakeet({ address, credentials: () => ({}) as grpc.ChannelCredentials, deadlineMs: 10_000,
      deadlineMsPerSecond: 0 })
    expect(await broken(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'CLIENT' })
    // Credentials made on the first call, so one that cannot be made fails that call, not the backend's start.
    const noTls = createParakeet({ address, credentials: () => { throw new Error('no TLS') }, deadlineMs: 10_000,
      deadlineMsPerSecond: 0 })
    expect(await noTls(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'CLIENT' })
    expect(seen).toEqual([])
    expect(streamSeen).toEqual([])
  })

  it('a key it cannot send is failed with CLIENT, and nothing of the key', async () => {
    // grpc-js refuses a header value outside printable ASCII with an error that quotes the value: the key.
    env.NVIDIA_API_KEY = 'test-nvidia-key\u00e9'
    for (const lang of ['vi', 'en']) {
      const result = await local()(wavFile(), lang)
      expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'CLIENT' })
      expect(JSON.stringify(result)).not.toContain('test-nvidia-key')
    }
    expect(seen).toEqual([])
    expect(streamSeen).toEqual([])
  })

  it('a key set with whitespace around it is sent trimmed, and whitespace alone is no key', async () => {
    // A secret pasted with its newline: sent as it is, it would be an illegal header on every call.
    streamAnswer = (call) => {
      call.write({ results: [final('xin chào')] })
      call.end()
    }
    env.NVIDIA_API_KEY = ' test-nvidia-key\n'
    expect(parakeetFallback('vi')).toBe(true)
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: 'xin chào', outcome: 'text', ms: expect.any(Number) })
    expect(streamSeen[0]!.metadata.get('authorization')).toEqual(['Bearer test-nvidia-key'])
    env.NVIDIA_API_KEY = ' \n'
    expect(parakeetFallback('vi')).toBe(false)
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    expect(streamSeen).toHaveLength(1)
  })

  it('keeps its connection through 5 quiet minutes, not grpc-js\'s 30', async () => {
    // A fallback is rare, and a NAT may drop an idle connection long before grpc-js would close it.
    const Real = loadRivaAsr()
    let options: unknown
    vi.mocked(loadRivaAsr).mockImplementationOnce(() => class extends Real {
      constructor(...args: ConstructorParameters<typeof Real>) {
        super(...args)
        options = args[2]
      }
    } as typeof Real)
    expect((await local()(wavFile(), 'vi')).outcome).toBe('empty')
    expect(options).toMatchObject({ 'grpc.client_idle_timeout_ms': 5 * 60_000 })
  })

  it('unary: an answer it cannot read is failed with RESPONSE, and does not throw', async () => {
    // The protos fill every field, so only a client of the test's own can answer with a result that has none.
    vi.mocked(loadRivaAsr).mockImplementationOnce(() => class {
      Recognize(_request: unknown, _metadata: unknown, _options: unknown, done: (error: null, response: unknown) => void) {
        setImmediate(() => done(null, { results: [{ alternatives: null }] }))
      }
    } as unknown as ReturnType<typeof loadRivaAsr>)
    expect(await local()(wavFile(), 'en')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
  })

  it('with no key the fallback is off and nothing is sent', async () => {
    for (const key of [undefined, '']) {
      env.NVIDIA_API_KEY = key
      expect(parakeetFallback('vi')).toBe(false)
      expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    }
    expect(seen).toEqual([])
    expect(streamSeen).toEqual([])
    env.NVIDIA_API_KEY = 'test-nvidia-key'
    expect([parakeetFallback('vi'), parakeetFallback('en'), parakeetFallback('ja')]).toEqual([true, true, false])
  })

  it('a WAV it cannot send as 16-bit mono PCM is failed with AUDIO, and nothing is sent', async () => {
    expect(await local()(wavFile({ channels: 2 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' })
    expect(seen).toEqual([])
    expect(streamSeen).toEqual([])
  })
})
