import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWhisper, voicedPieces, WHISPER_TARGET, whisperFallback } from './whisper.js'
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
    expect(WHISPER_TARGET).toStrictEqual({
      endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions',
      key: expect.any(Function),
      deadlineMs: 5_000,
      deadlineMsPerSecond: 250,
    })
    env.JEV_OPENROUTER_API_KEY = ` ${KEY}\n`
    expect(WHISPER_TARGET.key()).toBe(KEY)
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
    const clip = spoken(2, 24_000, fllr)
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

  it('sends speech of 30 s or less in one call', async () => {
    const clip = spoken(30)
    expect((await whisper()(clip, 'en')).transcript).toBe('piece 0')
    expect(calls).toHaveLength(1)
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip))
  })

  it('cuts longer unbroken speech at the quietest 20 ms frame in the last 5 s of its first 30 s', async () => {
    const clip = spoken(40)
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
    const clip = spoken(40, 11_025)
    // A silent frame at sample 297,000 (26.94 s), on the 220-sample grid and not on a 221-sample one.
    clip.subarray(44).fill(0, 297_000 * 2, (297_000 + 220) * 2)
    await whisper()(clip, 'en')
    expect(sentSamples()).toEqual([297_000, 441_000 - 297_000])
  })

  it('cuts at the latest of equally quiet frames, and leaves the last piece 1 s at least: 60 s in three', async () => {
    // The breaths' frames tie: the latest in [25 s, 30 s) wins, at 29.58 s. The second piece's search ends 1 s before
    // the clip does, at 59 s, so its cut is at the breath before, at 58.58 s.
    const even = wavFile({ seconds: 60 })
    level(pcmOf(even), 0, 60, 1_000)
    breathe(pcmOf(even), 60)
    await whisper()(even, 'en')
    expect(sentSamples()).toEqual([473_280, 464_000, 22_720])
  })

  it('a clip just over 30 s keeps 1 s at least in its last piece', async () => {
    const even = wavFile({ seconds: 30.05 })
    level(pcmOf(even), 0, 30.05, 1_000)
    breathe(pcmOf(even), 30.05)
    await whisper()(even, 'en')
    // The search ends at 29.05 s, so the latest breath frame before it is at 28.58 s.
    expect(sentSamples()).toEqual([457_280, 23_520])
  })

  it('a clip whose quietest frames are past 29.5 s is cut 1 s before its speech ends at least', async () => {
    const clip = spoken(30.5)
    pcmOf(clip).fill(0, Math.round(29.9 * 32_000))
    await whisper()(clip, 'en')
    expect(calls).toHaveLength(2)
    expect(readWav(calls[1]!.body.input_audio.data).pcm.length / 2).toBeGreaterThanOrEqual(16_000)
  })

  it('cuts speech just over 30 s into two', async () => {
    await whisper()(spoken(30.02), 'en')
    expect(calls).toHaveLength(2)
  })

  it('sends no silence before the speech or after it but 200 ms', async () => {
    const trailing = made(14, [10, 14, 0])
    await whisper()(trailing, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(trailing).subarray(0, 10.2 * 32_000))

    calls = []
    const leading = made(14, [0, 4, 0])
    await whisper()(leading, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(leading).subarray(3.8 * 32_000))
  })

  it('a tail of noise under the floor is not sent, as silence is not', async () => {
    await whisper()(made(14, [10, 14, 150]), 'vi')
    expect(sentSamples()).toEqual([10.2 * 16_000])
  })

  it('a tail of hum under three times the clip\'s quiet is not sent, though over the floor', async () => {
    await whisper()(made(14, [0, 10, 20_000], [10, 14, 1_000]), 'vi')
    expect(sentSamples()).toEqual([10.2 * 16_000])
  })

  it('a quiet speaker over a quieter room is still heard: the threshold is relative, with a floor', async () => {
    const clip = made(9, [0, 9, 150], [2, 7, 500])
    expect((await whisper()(clip, 'vi')).transcript).toBe('piece 0')
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(1.8 * 32_000, 7.2 * 32_000))
  })

  it('sends the speech alone: not the taps that start and end a dial recording, the silence or the room after', async () => {
    // A full-scale tap of two frames at each end, 1 s of silence, 10 s of speech at 3,000 and 4 s of room at 450.
    const clip = made(15.08, [0, 0.04, 32_767], [0.04, 1.04, 0], [1.04, 11.04, 3_000], [11.04, 15.04, 450], [15.04, 15.08, 32_767])
    await whisper()(clip, 'vi')
    expect(sentSamples()).toHaveLength(1)
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(0.84 * 32_000, 11.24 * 32_000))
  })

  it('a pause is never sent: the speech either side goes up joined, in one call', async () => {
    const clip = made(13, [5, 8, 0])
    await whisper()(clip, 'vi')
    const joined = Buffer.concat([pcmOf(clip).subarray(0, 5.2 * 32_000), pcmOf(clip).subarray(7.8 * 32_000)])
    expect(sentSamples()).toEqual([10.4 * 16_000])
    expect(readWav(calls[0]!.body.input_audio.data).pcm).toEqual(joined)
    expect(voicedPieces(pcmOf(clip), 16_000)).toEqual([joined])
  })

  it('room noise in a pause is not sent', async () => {
    const clip = made(13, [0, 13, 3_000], [5, 8, 450])
    await whisper()(clip, 'vi')
    expect(readWav(calls[0]!.body.input_audio.data).pcm)
      .toEqual(Buffer.concat([pcmOf(clip).subarray(0, 5.2 * 32_000), pcmOf(clip).subarray(7.8 * 32_000)]))
  })

  it('speech spans over 30 s together go up in two pieces, in order', async () => {
    // Speech to 20 s, a pause to 23 s, speech to 40 s: spans of 20.2 s and 17.2 s.
    const clip = spoken(40)
    level(pcmOf(clip), 20, 23, 0)
    const result = await whisper()(clip, 'vi')
    expect(sentSamples()).toEqual([20.2 * 16_000, 17.2 * 16_000])
    expect(readWav(calls[1]!.body.input_audio.data).pcm).toEqual(pcmOf(clip).subarray(22.8 * 32_000))
    expect(result).toStrictEqual({ transcript: 'piece 0 piece 1', outcome: 'text', ms: expect.any(Number) })
  })

  it('a clip with no speech is empty QUIET, with no call: silence, noise, or room with a tap at each end', async () => {
    const tapped = made(10, [0, 10, 450], [0, 0.04, 32_767], [9.96, 10, 32_767])
    for (const clip of [made(40, [0, 40, 0]), made(40, [0, 40, 150]), tapped]) {
      expect(await whisper()(clip, 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: 0, status: 'QUIET' })
    }
    expect(stubFetch).not.toHaveBeenCalled()
  })

  it('sends the pieces at once and joins their words in order, blanks dropped, even when a later piece answers first', async () => {
    const answers: Array<(response: Response) => void> = []
    answer = () => new Promise((resolve) => { answers.push(resolve) })
    const pending = whisper()(spoken(70), 'vi')
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    answers[2]!(json({ text: ' ba. ' }))
    answers[1]!(json({ text: '  ' }))
    answers[0]!(json({ text: 'một, hai' }))
    expect(await pending).toStrictEqual({ transcript: 'một, hai ba.', outcome: 'text', ms: expect.any(Number) })
  })

  it('no words in any piece is empty', async () => {
    answer = async () => json({ text: ' \n', usage: { seconds: 2 } })
    expect(await whisper()(spoken(40), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('a piece answered with another HTTP status fails the clip with that status, and aborts the others', async () => {
    const signals: AbortSignal[] = []
    answer = async (index, signal) => {
      signals.push(signal)
      return index === 0 ? json({ error: { message: `Insufficient credits for ${KEY}` } }, 402) : hang(index, signal)
    }
    const result = await whisper()(spoken(40), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: '402' })
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('a network error is failed NETWORK, with none of its words', async () => {
    answer = async () => { throw new TypeError(`fetch failed: Bearer ${KEY}`) }
    const result = await whisper()(spoken(1), 'vi')
    expect(result).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'NETWORK' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('an answer that is not JSON, or has no string text, is failed RESPONSE', async () => {
    for (const body of [new Response('<html>busy</html>', { status: 200 }), json({ usage: {} }), json({ text: 5 }), json(null)]) {
      answer = async () => body
      expect(await whisper()(spoken(1), 'vi')).toStrictEqual({ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'RESPONSE' })
    }
  })

  it('one deadline for the whole clip, growing with it: past it is timeout, and every call is aborted', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    answer = (index, signal) => { signals.push(signal); return hang(index, signal) }
    let result: unknown
    // 1 s plus 100 ms for each of 40 s: 5 s, though each piece alone is at most 30 s.
    void whisper(1_000, 100)(spoken(40), 'vi').then((r) => { result = r })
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
