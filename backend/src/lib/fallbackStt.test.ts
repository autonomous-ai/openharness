import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFallbackStt, FALLBACK_TARGET, sttFallback, trimmedAudio } from './fallbackStt.js'
import { wavFile } from './wav.test-support.js'

const env = vi.hoisted(() => ({ JEV_OPENROUTER_API_KEY: undefined as string | undefined }))
vi.mock('../config/env.js', () => ({ env }))

// #5574: the client is tested against a stubbed fetch; it never calls OpenRouter.

const KEY = 'test-openrouter-key'
const ENDPOINT = 'https://openrouter.test/api/v1/audio/transcriptions'

interface Call { url: string; init: RequestInit; body: { model: string; input_audio: { data: string; format: string }; language: string } }
let calls: Call[]
/** Answers the call at this index (0 first); the default answers `{ text: 'words <index>' }`. */
let answer: (index: number, signal: AbortSignal) => Promise<Response>

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const stubFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const index = calls.length
  calls.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) })
  return answer(index, init!.signal!)
})

beforeEach(() => {
  env.JEV_OPENROUTER_API_KEY = KEY
  calls = []
  stubFetch.mockClear()
  answer = async (index) => json({ text: `words ${index}` })
})
afterEach(() => { vi.useRealTimers() })

const fallback = (deadlineMs = 10_000, deadlineMsPerSecond = 0) =>
  createFallbackStt({ endpoint: ENDPOINT, key: () => env.JEV_OPENROUTER_API_KEY?.trim() || undefined, deadlineMs, deadlineMsPerSecond,
    fetch: stubFetch as unknown as typeof fetch })

/** A call that answers only when its signal aborts, and then by rejecting as fetch does. */
const hang = (_index: number, signal: AbortSignal) => new Promise<Response>((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})

/** The samples of a 16 kHz clip made by wavFile (its data starts at byte 44). */
const pcmOf = (file: Buffer) => file.subarray(44)

/** Sets samples from `from` to `to` seconds to ±`rms`, alternating: every 20 ms frame there has that RMS, and all of
 *  them tie. 0 is digital silence. */
function level(pcm: Buffer, from: number, to: number, rms: number, rate = 16_000): void {
  for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) pcm.writeInt16LE(i % 2 ? -rms : rms, i * 2)
}

/** A 16 kHz clip of `seconds`, its samples set by `parts` of [from, to, rms] in turn. */
function made(seconds: number, ...parts: Array<[number, number, number]>): Buffer {
  const file = wavFile({ seconds })
  for (const [from, to, rms] of parts) level(pcmOf(file), from, to, rms)
  return file
}

/** The same samples, compared as bytes: toEqual walks a buffer of megabytes element by element, for seconds. */
function expectAudio(actual: Buffer | null, expected: Buffer): void {
  expect(actual?.length).toBe(expected.length)
  expect(Buffer.compare(actual!, expected)).toBe(0)
}

/** How many samples each call sent. */
const sentSamples = () => calls.map((call) => readWav(call.body.input_audio.data).pcm.length / 2)

/** What a sent WAV says about itself, read byte by byte. */
function readWav(base64: string): { rate: number; channels: number; bits: number; format: number; pcm: Buffer } {
  const file = Buffer.from(base64, 'base64')
  expect(file.toString('ascii', 0, 4)).toBe('RIFF')
  expect(file.readUInt32LE(4)).toBe(file.length - 8)
  expect(file.toString('ascii', 8, 16)).toBe('WAVEfmt ')
  expect(file.readUInt32LE(16)).toBe(16)
  expect(file.toString('ascii', 36, 40)).toBe('data')
  expect(file.readUInt32LE(40)).toBe(file.length - 44)
  const rate = file.readUInt32LE(24)
  expect(file.readUInt32LE(28)).toBe(rate * 2)
  expect(file.readUInt16LE(32)).toBe(2)
  return { format: file.readUInt16LE(20), channels: file.readUInt16LE(22), rate, bits: file.readUInt16LE(34), pcm: file.subarray(44) }
}

describe('the production client', () => {
  it('asks OpenRouter on the trimmed key, in 5 s plus 400 ms a second of the clip', () => {
    expect(FALLBACK_TARGET).toStrictEqual({
      endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions',
      key: expect.any(Function),
      deadlineMs: 5_000,
      deadlineMsPerSecond: 400,
    })
    env.JEV_OPENROUTER_API_KEY = ` ${KEY}\n`
    expect(FALLBACK_TARGET.key()).toBe(KEY)
  })
})

describe('sttFallback', () => {
  it('is on with a key, for every language, and off with none or whitespace alone', () => {
    expect(sttFallback()).toBe(true)
    env.JEV_OPENROUTER_API_KEY = undefined
    expect(sttFallback()).toBe(false)
    env.JEV_OPENROUTER_API_KEY = ' \n'
    expect(sttFallback()).toBe(false)
  })
})

describe('the fallback client', () => {
  it('posts the clip as a 16-bit mono WAV with the model, the language and the bearer key', async () => {
    env.JEV_OPENROUTER_API_KEY = ` ${KEY}\n`
    // Another chunk before the samples and a 24 kHz rate: the speech is sent with a 44-byte header at the clip's rate.
    const fllr = Buffer.concat([Buffer.from('FLLR', 'ascii'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)])
    const clip = wavFile({ seconds: 2, rate: 24_000, before: fllr })
    const result = await fallback()(clip, 'vi')
    expect(result).toStrictEqual({ transcript: 'words 0', outcome: 'text', ms: expect.any(Number) })
    expect(calls).toHaveLength(1)
    const [{ url, init, body }] = calls
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' })
    expect(Object.keys(body).sort()).toEqual(['input_audio', 'language', 'model'])
    expect(body.model).toBe('openai/gpt-4o-transcribe')
    expect(body.language).toBe('vi')
    expect(body.input_audio.format).toBe('wav')
    const sent = readWav(body.input_audio.data)
    expect(sent).toMatchObject({ format: 1, channels: 1, rate: 24_000, bits: 16 })
    expectAudio(sent.pcm, clip.subarray(clip.length - 2 * 24_000 * 2))
  })

  it('sends a whole minute of unbroken speech in one call, uncut', async () => {
    const clip = wavFile({ seconds: 60 })
    expect((await fallback()(clip, 'en')).transcript).toBe('words 0')
    expect(calls).toHaveLength(1)
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip))
  })

  it('sends no silence before the speech or after it but 300 ms', async () => {
    const trailing = made(14, [10, 14, 0])
    await fallback()(trailing, 'vi')
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(trailing).subarray(0, 10.3 * 32_000))

    calls = []
    const leading = made(14, [0, 4, 0])
    await fallback()(leading, 'vi')
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(leading).subarray(3.7 * 32_000))
  })

  it('sends the pauses between the speech untouched', async () => {
    // Silence to 1 s, speech, pauses of 3 s and 4 s, speech to 21 s, silence to 22 s: 0.7 s to 21.3 s goes up whole.
    const clip = made(22, [0, 1, 0], [6, 9, 0], [13, 17, 0], [21, 22, 0])
    await fallback()(clip, 'vi')
    expect(sentSamples()).toEqual([20.6 * 16_000])
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip).subarray(0.7 * 32_000, 21.3 * 32_000))
    expectAudio(trimmedAudio(pcmOf(clip), 16_000), pcmOf(clip).subarray(0.7 * 32_000, 21.3 * 32_000))
  })

  it('a tail of noise under the floor is not sent, as silence is not', async () => {
    await fallback()(made(14, [10, 14, 150]), 'vi')
    expect(sentSamples()).toEqual([10.3 * 16_000])
  })

  it('a tail of hum under a tenth of the speech is not sent, though over the floor', async () => {
    await fallback()(made(14, [0, 10, 5_000], [10, 14, 450]), 'vi')
    expect(sentSamples()).toEqual([10.3 * 16_000])
  })

  it('a quiet speaker over a quieter room is still heard: the threshold is relative, with a floor', async () => {
    const clip = made(9, [0, 9, 150], [2, 7, 400])
    expect((await fallback()(clip, 'vi')).transcript).toBe('words 0')
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip).subarray(1.7 * 32_000, 7.3 * 32_000))
  })

  it('sends the speech alone: not the taps that start and end a dial recording, the silence or the noise after', async () => {
    // A full-scale tap of two frames at each end, 1 s of silence, 10 s of speech at 3,000 and 4 s of noise at 150.
    const clip = made(15.08, [0, 0.04, 32_767], [0.04, 1.04, 0], [1.04, 11.04, 3_000], [11.04, 15.04, 150], [15.04, 15.08, 32_767])
    await fallback()(clip, 'vi')
    expect(sentSamples()).toHaveLength(1)
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip).subarray(0.74 * 32_000, 11.34 * 32_000))
  })

  it('speech is 16 voiced frames unbroken: 320 ms is sent with 300 ms either side, 300 ms is QUIET', () => {
    const run = made(2, [0, 2, 0], [1, 1.32, 3_000])
    expectAudio(trimmedAudio(pcmOf(run), 16_000), pcmOf(run).subarray(0.7 * 32_000, 1.62 * 32_000))
    expect(trimmedAudio(pcmOf(made(2, [0, 2, 0], [1, 1.3, 3_000])), 16_000)).toBeNull()
  })

  it('a softer start over a tenth of the speech is kept', () => {
    const clip = made(7, [0, 7, 0], [1, 1.5, 400], [1.5, 6, 3_000])
    expectAudio(trimmedAudio(pcmOf(clip), 16_000), pcmOf(clip).subarray(0.7 * 32_000, 6.3 * 32_000))
  })

  it('trims on 20 ms frames of whole samples at another rate, keeping the samples after the last frame', async () => {
    // 11,025 Hz: 220-sample frames, 150 of them and 75 samples over. Silence to 1 s: the first speech frame starts at
    // sample 11,000, so the clip goes up from 15 frames before it, sample 7,700, to its very end.
    const clip = wavFile({ seconds: 3, rate: 11_025 })
    level(pcmOf(clip), 0, 1, 0, 11_025)
    await fallback()(clip, 'vi')
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip).subarray(7_700 * 2))
  })

  it('a short reply between two taps is heard: a tap never lifts the cut-off over what the dial gate hears', async () => {
    // 1 s: a full-scale tap of two frames at each end and 0.4 s of speech at 1,500, which the dial's gate hears.
    const clip = made(1, [0, 1, 0], [0, 0.04, 32_767], [0.3, 0.7, 1_500], [0.96, 1, 32_767])
    expect((await fallback()(clip, 'vi')).transcript).toBe('words 0')
    expectAudio(readWav(calls[0]!.body.input_audio.data).pcm, pcmOf(clip))
  })

  it('a clip with no speech is empty QUIET, with no call: silence, noise, or noise with a tap at each end', async () => {
    const tapped = made(10, [0, 10, 150], [0, 0.04, 32_767], [9.96, 10, 32_767])
    for (const clip of [made(40, [0, 40, 0]), made(40, [0, 40, 150]), tapped]) {
      expect(await fallback()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: 0, status: 'QUIET' })
      expect(trimmedAudio(pcmOf(clip), 16_000)).toBeNull()
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('an answer with no words is empty, with no status', async () => {
    answer = async () => json({ text: ' \n', usage: { seconds: 2 } })
    expect(await fallback()(wavFile({ seconds: 40 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('an answer with another HTTP status is failed with that status, and none of its words', async () => {
    answer = async () => json({ error: { message: `Insufficient credits for ${KEY}` } }, 402)
    const result = await fallback()(wavFile({ seconds: 40 }), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: '402' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('a network error is failed NETWORK, with none of its words', async () => {
    answer = async () => { throw new TypeError(`fetch failed: Bearer ${KEY}`) }
    const result = await fallback()(wavFile({ seconds: 1 }), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'NETWORK' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('an answer that is not JSON, or has no string text, is failed RESPONSE', async () => {
    for (const body of [new Response('<html>busy</html>', { status: 200 }), json({ usage: {} }), json({ text: 5 }), json(null)]) {
      answer = async () => body
      expect(await fallback()(wavFile({ seconds: 1 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
    }
  })

  it('the deadline grows with the whole clip: past it is timeout, and the call is aborted', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    answer = (index, signal) => { signals.push(signal); return hang(index, signal) }
    let result: unknown
    // 1 s plus 100 ms for each of the 40 s the clip came with, though 1.3 s of it is sent: 5 s.
    void fallback(1_000, 100)(made(40, [1, 40, 0]), 'vi').then((r) => { result = r })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(result).toBeUndefined()
    expect(signals.map((signal) => signal.aborted)).toEqual([false])
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
  })

  it('a clip that is not 16-bit mono PCM, or has no whole sample, is failed AUDIO with no call', async () => {
    for (const clip of [wavFile({ seconds: 0 }), wavFile({ channels: 2 }), wavFile({ bits: 8 })]) {
      expect(await fallback()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('with no key it fails with no call', async () => {
    for (const key of [undefined, ' \n']) {
      env.JEV_OPENROUTER_API_KEY = key
      expect(await fallback()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })
})
