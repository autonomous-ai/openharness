import * as grpc from '@grpc/grpc-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createParakeet, parakeetFallback, parakeetModel } from './parakeet.js'
import { loadRivaAsr } from './rivaAsr.js'
import { wavFile } from './wav.test-support.js'

const env = vi.hoisted(() => ({ NVIDIA_API_KEY: undefined as string | undefined }))
vi.mock('../config/env.js', () => ({ env }))

// #5574: the client is tested against a real gRPC server on localhost that serves the vendored Riva service, so the
// request is checked as NVIDIA would receive it. It never calls NVIDIA.

interface Seen {
  request: { config: Record<string, unknown>; audio: Uint8Array }
  metadata: grpc.Metadata
}
type Answer = (call: grpc.ServerUnaryCall<Seen['request'], unknown>, done: grpc.sendUnaryData<unknown>) => void

const seen: Seen[] = []
let answer: Answer = (_call, done) => done(null, { results: [] })
let server: grpc.Server
let address: string

beforeAll(async () => {
  server = new grpc.Server()
  server.addService(loadRivaAsr().service, {
    Recognize: (call: grpc.ServerUnaryCall<Seen['request'], unknown>, done: grpc.sendUnaryData<unknown>) => {
      seen.push({ request: call.request, metadata: call.metadata })
      answer(call, done)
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
})

const local = (deadlineMs = 10_000) => createParakeet({ address, credentials: grpc.credentials.createInsecure(), deadlineMs })

describe('the Parakeet client', () => {
  it('sends the WAV\'s PCM at its own rate, the row\'s language and function id and the key, and gives back the words', async () => {
    answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: ' xin chào ' }] }] })
    const audio = wavFile({ rate: 22_050 })
    expect(await local()(audio, 'vi')).toEqual({ transcript: 'xin chào', outcome: 'text', ms: expect.any(Number) })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.request.config).toMatchObject({ encoding: 'LINEAR_PCM', sample_rate_hertz: 22_050, language_code: 'vi-VN',
      max_alternatives: 1, enable_automatic_punctuation: true, audio_channel_count: 1 })
    expect(Buffer.from(seen[0]!.request.audio)).toEqual(audio.subarray(44))
    expect(seen[0]!.metadata.get('function-id')).toEqual(['f3dff2bb-99f9-403d-a5f1-f574a757deb0'])
    expect(seen[0]!.metadata.get('authorization')).toEqual(['Bearer test-nvidia-key'])
  })

  it('asks the European model for en, with en-US (the non-vi row)', async () => {
    answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: 'hello there' }] }] })
    expect(await local()(wavFile(), 'en')).toStrictEqual({ transcript: 'hello there', outcome: 'text', ms: expect.any(Number) })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.metadata.get('function-id')).toEqual(['2b940e91-a70e-4483-a958-d50408b96589'])
    expect(seen[0]!.request.config).toMatchObject({ language_code: 'en-US', sample_rate_hertz: 16_000 })
  })

  it('has a row for vi, en, de, fr, es and it, and none for ja', async () => {
    const european = (languageCode: string) => ({ model: 'parakeet-tdt-0.6b', functionId: '2b940e91-a70e-4483-a958-d50408b96589', languageCode })
    const rows = Object.fromEntries(['vi', 'en', 'de', 'fr', 'es', 'it', 'ja', 'constructor'].map((lang) => [lang, parakeetModel(lang)]))
    expect(rows).toStrictEqual({
      vi: { model: 'parakeet-ctc-0.6b-vi', functionId: 'f3dff2bb-99f9-403d-a5f1-f574a757deb0', languageCode: 'vi-VN' },
      en: european('en-US'),
      de: european('de-DE'),
      fr: european('fr-FR'),
      es: european('es-ES'),
      it: european('it-IT'),
      ja: undefined,
      constructor: undefined,
    })
    // No row, no call.
    expect(await local()(wavFile(), 'ja')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    expect(seen).toEqual([])
  })

  it('joins the words of every result', async () => {
    // A long clip comes back as one result per pause; one with no words, or none at all, adds no space.
    answer = (_call, done) => done(null, { results: [
      { alternatives: [{ transcript: ' xin chào ' }] },
      { alternatives: [{ transcript: '  ' }] },
      { alternatives: [] },
      { alternatives: [{ transcript: 'các bạn' }] },
    ] })
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: 'xin chào các bạn', outcome: 'text', ms: expect.any(Number) })
  })

  it('no words is empty', async () => {
    answer = (_call, done) => done(null, { results: [] })
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
    answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: '  ' }] }] })
    expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('past its deadline is timeout', async () => {
    answer = () => {}
    expect(await local(50)(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(seen).toHaveLength(1)
  })

  it('a gRPC error is failed with its status name, and nothing of its details', async () => {
    for (const status of ['NOT_FOUND', 'UNAUTHENTICATED'] as const) {
      answer = (_call, done) => done({ code: grpc.status[status], details: 'Bearer test-nvidia-key xin chào' })
      const result = await local()(wavFile(), 'vi')
      expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status })
      expect(JSON.stringify(result)).not.toContain('test-nvidia-key')
      expect(JSON.stringify(result)).not.toContain('xin')
    }
  })

  it('nobody listening is failed, UNAVAILABLE, and does not throw', async () => {
    const nobody = createParakeet({ address: '127.0.0.1:1', credentials: grpc.credentials.createInsecure(), deadlineMs: 10_000 })
    expect(await nobody(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'UNAVAILABLE' })
  })

  it('a client it cannot make is failed, and does not throw', async () => {
    // As when the protos are missing from the build: the route must get an answer, not an exception.
    const broken = createParakeet({ address, credentials: {} as grpc.ChannelCredentials, deadlineMs: 10_000 })
    expect(await broken(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number) })
    expect(seen).toEqual([])
  })

  it('with no key the fallback is off and nothing is sent', async () => {
    for (const key of [undefined, '']) {
      env.NVIDIA_API_KEY = key
      expect(parakeetFallback('vi')).toBe(false)
      expect(await local()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    }
    expect(seen).toEqual([])
    env.NVIDIA_API_KEY = 'test-nvidia-key'
    expect([parakeetFallback('vi'), parakeetFallback('en'), parakeetFallback('ja')]).toEqual([true, true, false])
  })

  it('a WAV it cannot send as 16-bit mono PCM is failed, and nothing is sent', async () => {
    expect(await local()(wavFile({ channels: 2 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    expect(seen).toEqual([])
  })
})
