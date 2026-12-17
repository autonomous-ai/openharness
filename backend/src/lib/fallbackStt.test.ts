import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFallbackStt, FALLBACK_TARGET, sttFallback, voicedAudio } from './fallbackStt.js'
import { wavFile } from './wav.test-support.js'

const env = vi.hoisted(() => ({ JEV_OPENROUTER_API_KEY: undefined as string | undefined }))
vi.mock('../config/env.js', () => ({ env }))

// #5574: the client is tested against a stubbed fetch; it never calls OpenRouter.

const KEY = 'test-openrouter-key'
const ENDPOINT = 'https://openrouter.test/api/v1/audio/transcriptions'

interface Call { url: string; init: RequestInit; body: { model: string; input_audio: { data: string; format: string }; language: string } }
let calls: Call[]
/** Answers the call at this index (0 first); the default answers `{ text: 'piece <index>' }`. */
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
  answer = async (index) => json({ text: `piece ${index}` })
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

/**
 * A breath at RMS 100 from 0.35 s to 0.6 s of every whole second: under the voice, and a quarter of the frames, so the
 * clip's 20th-percentile frame is a breath, as a speaker's quiet between words is; never 0.8 s, so never a pause. A clip
 * whose frames are all equally loud, as wavFile's alone are, holds no frame above its own quiet: no voice.
 */
function breathe(pcm: Buffer, seconds: number, rate = 16_000): void {
  for (let k = 0; k + 1 <= seconds; k++) level(pcm, k + 0.35, k + 0.6, 100, rate)
}

/** wavFile's loud samples, breathed: speech from start to end, in one span. */
function spoken(seconds: number, rate = 16_000, before?: Buffer): Buffer {
  const file = wavFile({ seconds, rate, before })
  breathe(file.subarray(file.length - Math.round(seconds * rate) * 2), seconds, rate)
  return file
}

/** A 16 kHz clip of `seconds`, its samples set by `parts` of [from, to, rms] in turn. */
function made(seconds: number, ...parts: Array<[number, number, number]>): Buffer {
  const file = wavFile({ seconds })
  for (const [from, to, rms] of parts) level(pcmOf(file), from, to, rms)
  return file
}

/** How many samples each call sent. */
const sentSamples = () => calls.map((call) => readWav(call.body.input_audio.data).pcm.length / 2)

/** What a piece's WAV says about itself, read byte by byte. */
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
  it('asks OpenRouter on the trimmed key, in 5 s plus 250 ms a second of the clip', () => {
    expect(FALLBACK_TARGET).toStrictEqual({
      endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions',
      key: expect.any(Function),
      deadlineMs: 5_000,
      deadlineMsPerSecond: 250,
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
    // Another chunk before the samples and a 24 kHz rate: the piece is rebuilt with a 44-byte header at the clip's rate.
    const fllr = Buffer.concat([Buffer.from('FLLR', 'ascii'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)])
    const clip = spoken(2, 24_000, fllr)
    const result = await fallback()(clip, 'vi')
    expect(result).toStrictEqual({ transcript: 'piece 0', outcome: 'text', ms: expect.any(Number) })
    expect(calls).toHaveLength(1)
    const [{ url, init, body }] = calls
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' })
    expect(Object.keys(body).sort()).toEqual(['input_audio', 'language', 'model'])
    expect(body.model).toBe('openai/gpt-4o-transcribe')
    expect(body.language).toBe('vi')
    expect(body.input_audio.format).toBe('wav')
    const piece = readWav(body.input_audio.data)
    expect(piece).toMatchObject({ format: 1, channels: 1, rate: 24_000, bits: 16 })
    expect(piece.pcm).toEqual(clip.subarray(clip.length - 2 * 24_000 * 2))
  })

  it('sends a whole minute of unbroken speech in one call, uncut', async () => {
    const clip = spoken(60)
    expect((await fallback()(clip, 'en')).transcript).toBe('piece 0')
    expect(calls).toHaveLength(1)
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip))
  })

  it('sends no silence before the speech or after it but 200 ms', async () => {
    const trailing = made(14, [10, 14, 0])
    await fallback()(trailing, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(trailing).subarray(0, 10.2 * 32_000))

    calls = []
    const leading = made(14, [0, 4, 0])
    await fallback()(leading, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(leading).subarray(3.8 * 32_000))
  })

  it('a tail of noise under the floor is not sent, as silence is not', async () => {
    await fallback()(made(14, [10, 14, 150]), 'vi')
    expect(sentSamples()).toEqual([10.2 * 16_000])
  })

  it('a tail of hum under three times the clip\'s quiet is not sent, though over the floor', async () => {
    await fallback()(made(14, [0, 10, 20_000], [10, 14, 1_000]), 'vi')
    expect(sentSamples()).toEqual([10.2 * 16_000])
  })

  it('a quiet speaker over a quieter room is still heard: the threshold is relative, with a floor', async () => {
    const clip = made(9, [0, 9, 150], [2, 7, 500])
    expect((await fallback()(clip, 'vi')).transcript).toBe('piece 0')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(1.8 * 32_000, 7.2 * 32_000))
  })

  it('sends the speech alone: not the taps that start and end a dial recording, the silence or the room after', async () => {
    // A full-scale tap of two frames at each end, 1 s of silence, 10 s of speech at 3,000 and 4 s of room at 450.
    const clip = made(15.08, [0, 0.04, 32_767], [0.04, 1.04, 0], [1.04, 11.04, 3_000], [11.04, 15.04, 450], [15.04, 15.08, 32_767])
    await fallback()(clip, 'vi')
    expect(sentSamples()).toHaveLength(1)
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(0.84 * 32_000, 11.24 * 32_000))
  })

  it('a pause of 0.8 s or more is never sent: the speech around each goes up joined in order, in one call', async () => {
    const clip = made(20, [5, 8, 0], [12, 16, 0])
    await fallback()(clip, 'vi')
    const at = (from: number, to = 20) => pcmOf(clip).subarray(from * 32_000, to * 32_000)
    const joined = Buffer.concat([at(0, 5.2), at(7.8, 12.2), at(15.8)])
    expect(sentSamples()).toEqual([13.8 * 16_000])
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(joined)
    expect(voicedAudio(pcmOf(clip), 16_000)).toEqual(joined)
  })

  it('a pause just under 0.8 s is kept, as the quiet between words is; one of 0.8 s is not', () => {
    const kept = spoken(13)
    level(pcmOf(kept), 5, 5.78, 0)
    expect(voicedAudio(pcmOf(kept), 16_000)).toEqual(pcmOf(kept))
    const dropped = spoken(13)
    level(pcmOf(dropped), 5, 5.8, 0)
    expect(voicedAudio(pcmOf(dropped), 16_000))
      .toEqual(Buffer.concat([pcmOf(dropped).subarray(0, 5.2 * 32_000), pcmOf(dropped).subarray(5.6 * 32_000)]))
  })

  it('room noise in a pause is not sent', async () => {
    const clip = made(13, [0, 13, 3_000], [5, 8, 450])
    await fallback()(clip, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm)
      .toEqual(Buffer.concat([pcmOf(clip).subarray(0, 5.2 * 32_000), pcmOf(clip).subarray(7.8 * 32_000)]))
  })

  it('a clip with no speech is empty QUIET, with no call: silence, noise, or room with a tap at each end', async () => {
    const tapped = made(10, [0, 10, 450], [0, 0.04, 32_767], [9.96, 10, 32_767])
    for (const clip of [made(40, [0, 40, 0]), made(40, [0, 40, 150]), tapped]) {
      expect(await fallback()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: 0, status: 'QUIET' })
      expect(voicedAudio(pcmOf(clip), 16_000)).toBeNull()
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('an answer with no words is empty, with no status', async () => {
    answer = async () => json({ text: ' \n', usage: { seconds: 2 } })
    expect(await fallback()(spoken(40), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('an answer with another HTTP status is failed with that status, and none of its words', async () => {
    answer = async () => json({ error: { message: `Insufficient credits for ${KEY}` } }, 402)
    const result = await fallback()(spoken(40), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: '402' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('a network error is failed NETWORK, with none of its words', async () => {
    answer = async () => { throw new TypeError(`fetch failed: Bearer ${KEY}`) }
    const result = await fallback()(spoken(1), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'NETWORK' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('an answer that is not JSON, or has no string text, is failed RESPONSE', async () => {
    for (const body of [new Response('<html>busy</html>', { status: 200 }), json({ usage: {} }), json({ text: 5 }), json(null)]) {
      answer = async () => body
      expect(await fallback()(spoken(1), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
    }
  })

  it('the deadline grows with the whole clip: past it is timeout, and the call is aborted', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    answer = (index, signal) => { signals.push(signal); return hang(index, signal) }
    let result: unknown
    // 1 s plus 100 ms for each of 40 s: 5 s.
    void fallback(1_000, 100)(spoken(40), 'vi').then((r) => { result = r })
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
