import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWhisper, WHISPER_DEADLINE_MS, WHISPER_DEADLINE_MS_PER_SECOND, WHISPER_ENDPOINT, WHISPER_MODEL, whisperFallback,
} from './whisper.js'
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

const whisper = (deadlineMs = 10_000, deadlineMsPerSecond = 0) =>
  createWhisper({ endpoint: ENDPOINT, key: () => env.JEV_OPENROUTER_API_KEY?.trim() || undefined, deadlineMs, deadlineMsPerSecond,
    fetch: stubFetch as unknown as typeof fetch })

/** A call that answers only when its signal aborts, and then by rejecting as fetch does. */
const hang = (_index: number, signal: AbortSignal) => new Promise<Response>((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})

/** The samples of a 16 kHz clip made by wavFile (its data starts at byte 44). */
const pcmOf = (file: Buffer) => file.subarray(44)

/** Sets a 16 kHz clip's samples from `from` to `to` seconds to ±`rms`, alternating: every 20 ms frame there has that
 *  RMS, and all of them tie. 0 is digital silence. */
function level(file: Buffer, from: number, to: number, rms: number): void {
  for (let i = Math.round(from * 16_000); i < Math.round(to * 16_000); i++) pcmOf(file).writeInt16LE(i % 2 ? -rms : rms, i * 2)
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
  it('asks OpenRouter for whisper-large-v3, 5 s plus 250 ms a second of the clip', () => {
    expect(WHISPER_ENDPOINT).toBe('https://openrouter.ai/api/v1/audio/transcriptions')
    expect(WHISPER_MODEL).toBe('openai/whisper-large-v3')
    expect([WHISPER_DEADLINE_MS, WHISPER_DEADLINE_MS_PER_SECOND]).toEqual([5_000, 250])
  })
})

describe('whisperFallback', () => {
  it('is on with a key, for every language, and off with none or whitespace alone', () => {
    expect(whisperFallback()).toBe(true)
    env.JEV_OPENROUTER_API_KEY = undefined
    expect(whisperFallback()).toBe(false)
    env.JEV_OPENROUTER_API_KEY = ' \n'
    expect(whisperFallback()).toBe(false)
  })
})

describe('the Whisper client', () => {
  it('posts the clip as a 16-bit mono WAV with the model, the language and the bearer key', async () => {
    env.JEV_OPENROUTER_API_KEY = ` ${KEY}\n`
    // Another chunk before the samples and a 24 kHz rate: the piece is rebuilt with a 44-byte header at the clip's rate.
    const fllr = Buffer.concat([Buffer.from('FLLR', 'ascii'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)])
    const clip = wavFile({ seconds: 2, rate: 24_000, before: fllr })
    const result = await whisper()(clip, 'vi')
    expect(result).toStrictEqual({ transcript: 'piece 0', outcome: 'text', ms: expect.any(Number) })
    expect(calls).toHaveLength(1)
    const [{ url, init, body }] = calls
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' })
    expect(Object.keys(body).sort()).toEqual(['input_audio', 'language', 'model'])
    expect(body.model).toBe('openai/whisper-large-v3')
    expect(body.language).toBe('vi')
    expect(body.input_audio.format).toBe('wav')
    const piece = readWav(body.input_audio.data)
    expect(piece).toMatchObject({ format: 1, channels: 1, rate: 24_000, bits: 16 })
    expect(piece.pcm).toEqual(clip.subarray(clip.length - 2 * 24_000 * 2))
  })

  it('sends a clip of 30 s or less in one call', async () => {
    const clip = wavFile({ seconds: 30 })
    expect((await whisper()(clip, 'en')).transcript).toBe('piece 0')
    expect(calls).toHaveLength(1)
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip))
  })

  it('cuts a longer clip at the quietest 20 ms frame in the last 5 s of its first 30 s', async () => {
    const clip = wavFile({ seconds: 40 })
    // A quiet frame at 27 s, its samples all 1: the quietest in [25 s, 30 s]. A silent one at 20 s is quieter, but
    // before the window, so it is not a cut.
    for (let i = 27 * 16_000; i < 27 * 16_000 + 320; i++) pcmOf(clip).writeInt16LE(1, i * 2)
    pcmOf(clip).fill(0, 20 * 32_000, 20 * 32_000 + 640)
    await whisper()(clip, 'en')
    expect(calls).toHaveLength(2)
    const [first, second] = calls.map((call) => readWav(call.body.input_audio.data).pcm)
    expect(first!.length).toBe(27 * 32_000)
    expect(Buffer.concat([first!, second!])).toEqual(pcmOf(clip))
    expect(calls.map((call) => call.body.language)).toEqual(['en', 'en'])
  })

  it('cuts on a 20 ms grid of whole samples at another rate, as the daemon does: 220 at 11,025 Hz', async () => {
    const clip = wavFile({ seconds: 40, rate: 11_025 })
    // A silent frame at sample 297,000 (26.94 s), on the 220-sample grid and not on a 221-sample one.
    clip.subarray(44).fill(0, 297_000 * 2, (297_000 + 220) * 2)
    await whisper()(clip, 'en')
    expect(calls.map((call) => readWav(call.body.input_audio.data).pcm.length / 2)).toEqual([297_000, 441_000 - 297_000])
  })

  it('cuts at the latest of equally quiet frames that ends by 30 s and leaves the last piece 1 s at least: 60 s in three', async () => {
    // All frames tie: the latest wins, whose start is 30 s less one 20 ms frame; the second piece's search ends 1 s
    // before the clip does, at 59 s, so its cut is at 58.98 s.
    const even = wavFile({ seconds: 60 })
    level(even, 0, 60, 1_000)
    await whisper()(even, 'en')
    expect(calls.map((call) => readWav(call.body.input_audio.data).pcm.length / 2)).toEqual([479_680, 464_000, 16_320])
  })

  it('a clip just over 30 s, its frames all equal, keeps 1 s at least in its last piece', async () => {
    const even = wavFile({ seconds: 30.05 })
    level(even, 0, 30.05, 1_000)
    await whisper()(even, 'en')
    // The search ends at 29.05 s, so the latest frame that ends by then starts at 29.02 s.
    expect(calls.map((call) => readWav(call.body.input_audio.data).pcm.length / 2)).toEqual([464_320, 16_480])
  })

  it('a clip whose quiet is only past 29.5 s keeps 1 s at least in its last piece', async () => {
    const clip = wavFile({ seconds: 30.5 })
    pcmOf(clip).fill(0, Math.round(29.9 * 32_000))
    await whisper()(clip, 'en')
    expect(calls).toHaveLength(2)
    expect(readWav(calls[1]!.body.input_audio.data).pcm.length / 2).toBeGreaterThanOrEqual(16_000)
  })

  it('sends no quiet before the speech and after it but 300 ms', async () => {
    const trailing = wavFile({ seconds: 14 })
    level(trailing, 10, 14, 0)
    await whisper()(trailing, 'vi')
    expect(sentSamples()).toEqual([10.3 * 16_000])
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(trailing).subarray(0, 10.3 * 32_000))

    calls = []
    const leading = wavFile({ seconds: 14 })
    level(leading, 0, 4, 0)
    await whisper()(leading, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(leading).subarray(3.7 * 32_000))
  })

  it('a tail of noise under the floor is trimmed as silence is', async () => {
    const clip = wavFile({ seconds: 14 })
    level(clip, 10, 14, 150)
    await whisper()(clip, 'vi')
    expect(sentSamples()).toEqual([10.3 * 16_000])
  })

  it('a tail of hum under a tenth of the speech is trimmed, though over the floor', async () => {
    const clip = wavFile({ seconds: 14 })
    level(clip, 0, 10, 20_000)
    level(clip, 10, 14, 1_000)
    await whisper()(clip, 'vi')
    expect(sentSamples()).toEqual([10.3 * 16_000])
  })

  it('a quiet speaker is still heard: the threshold is relative, with a floor', async () => {
    const clip = wavFile({ seconds: 5 })
    level(clip, 0, 5, 400)
    expect((await whisper()(clip, 'vi')).transcript).toBe('piece 0')
    expect(sentSamples()).toEqual([5 * 16_000])
  })

  it('a piece with no voice is not sent, and the others are joined in order', async () => {
    // Speech to 26 s, silence to 59 s, speech to the end: the second piece, 29.98-58.98 s, is all silence.
    const clip = wavFile({ seconds: 60 })
    level(clip, 26, 59, 0)
    const result = await whisper()(clip, 'vi')
    expect(sentSamples()).toEqual([479_680, 16_320])
    expect(readWav(calls[1]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(943_680 * 2))
    expect(result).toStrictEqual({ transcript: 'piece 0 piece 1', outcome: 'text', ms: expect.any(Number) })
  })

  it('a clip with no voice is empty, with no call', async () => {
    for (const rms of [0, 150]) {
      const clip = wavFile({ seconds: 40 })
      level(clip, 0, 40, rms)
      expect(await whisper()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: 0 })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('cuts a clip just over 30 s into two', async () => {
    await whisper()(wavFile({ seconds: 30.02 }), 'en')
    expect(calls).toHaveLength(2)
  })

  it('sends the pieces at once and joins their words in order, blanks dropped, even when a later piece answers first', async () => {
    const answers: Array<(response: Response) => void> = []
    answer = () => new Promise((resolve) => { answers.push(resolve) })
    const pending = whisper()(wavFile({ seconds: 70 }), 'vi')
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    answers[2]!(json({ text: ' ba. ' }))
    answers[1]!(json({ text: '  ' }))
    answers[0]!(json({ text: 'một, hai' }))
    expect(await pending).toStrictEqual({ transcript: 'một, hai ba.', outcome: 'text', ms: expect.any(Number) })
  })

  it('no words in any piece is empty', async () => {
    answer = async () => json({ text: ' \n', usage: { seconds: 2 } })
    expect(await whisper()(wavFile({ seconds: 40 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('a piece answered with another HTTP status fails the clip with that status, and aborts the others', async () => {
    const signals: AbortSignal[] = []
    answer = async (index, signal) => {
      signals.push(signal)
      return index === 0 ? json({ error: { message: `Insufficient credits for ${KEY}` } }, 402) : hang(index, signal)
    }
    const result = await whisper()(wavFile({ seconds: 40 }), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: '402' })
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('a network error is failed NETWORK, with none of its words', async () => {
    answer = async () => { throw new TypeError(`fetch failed: Bearer ${KEY}`) }
    const result = await whisper()(wavFile(), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'NETWORK' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('an answer that is not JSON, or has no string text, is failed RESPONSE', async () => {
    for (const body of [new Response('<html>busy</html>', { status: 200 }), json({ usage: {} }), json({ text: 5 }), json(null)]) {
      answer = async () => body
      expect(await whisper()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
    }
  })

  it('one deadline for the whole clip, growing with it: past it is timeout, and every call is aborted', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    answer = (index, signal) => { signals.push(signal); return hang(index, signal) }
    let result: unknown
    // 1 s plus 100 ms for each of 40 s: 5 s, though each piece alone is at most 30 s.
    void whisper(1_000, 100)(wavFile({ seconds: 40 }), 'vi').then((r) => { result = r })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(result).toBeUndefined()
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false])
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
  })

  it('a clip that is not 16-bit mono PCM, or has no whole sample, is failed AUDIO with no call', async () => {
    for (const clip of [wavFile({ seconds: 0 }), wavFile({ channels: 2 }), wavFile({ bits: 8 })]) {
      expect(await whisper()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('with no key it fails with no call', async () => {
    for (const key of [undefined, ' \n']) {
      env.JEV_OPENROUTER_API_KEY = key
      expect(await whisper()(wavFile(), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: 0 })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })
})
