import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFallbackStt, FALLBACK_TARGET, FOREIGN_LETTER, sttFallback } from './fallbackStt.js'
import { VOICE_WAV_LANGS } from './deepgramWav.js'
import { wavFile } from './wav.test-support.js'

const env = vi.hoisted(() => ({ JEV_OPENROUTER_API_KEY: undefined as string | undefined }))
vi.mock('../config/env.js', () => ({ env }))

// #5574: the client is tested against a stubbed fetch; it never calls OpenRouter.

const KEY = 'test-openrouter-key'
const ENDPOINT = 'https://openrouter.test/api/v1/audio/transcriptions'

interface Call { url: string; init: RequestInit; body: { model: string; input_audio: { data: string; format: string }; language: string; provider: unknown } }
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

const fallback = (deadlineMs = 10_000, deadlineMsPerSecond = 0, deadlineMaxMs = Infinity) =>
  createFallbackStt({ endpoint: ENDPOINT, key: () => env.JEV_OPENROUTER_API_KEY?.trim() || undefined, deadlineMs, deadlineMsPerSecond,
    deadlineMaxMs, fetch: stubFetch as unknown as typeof fetch })

/** A call that answers only when its signal aborts, and then by rejecting as fetch does. */
const hang = (_index: number, signal: AbortSignal) => new Promise<Response>((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})

/** The bytes the call at `index` sent, decoded. */
const sentBytes = (index = 0) => Buffer.from(calls[index]!.body.input_audio.data, 'base64')

/** The same bytes, compared as bytes: toEqual walks a buffer of megabytes element by element, for seconds. */
function expectBytes(actual: Buffer, expected: Buffer): void {
  expect(actual.length).toBe(expected.length)
  expect(Buffer.compare(actual, expected)).toBe(0)
}

describe('the production client', () => {
  it('asks OpenRouter on the trimmed key, in 5 s plus 400 ms a second of the clip, at most 90 s', () => {
    expect(FALLBACK_TARGET).toStrictEqual({
      endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions',
      key: expect.any(Function),
      deadlineMs: 5_000,
      deadlineMsPerSecond: 400,
      deadlineMaxMs: 90_000,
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
  it('posts the uploaded WAV exactly as it came, with the model, the language, the provider rules and the bearer key', async () => {
    env.JEV_OPENROUTER_API_KEY = ` ${KEY}\n`
    // Another chunk before the samples and a 24 kHz rate: every byte goes up as uploaded, header and chunk included.
    const fllr = Buffer.concat([Buffer.from('FLLR', 'ascii'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)])
    const clip = wavFile({ seconds: 2, rate: 24_000, before: fllr })
    const result = await fallback()(clip, 'vi')
    expect(result).toStrictEqual({ transcript: 'words 0', outcome: 'text', ms: expect.any(Number) })
    expect(calls).toHaveLength(1)
    const [{ url, init, body }] = calls
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' })
    expect(Object.keys(body).sort()).toEqual(['input_audio', 'language', 'model', 'provider'])
    expect(body.model).toBe('elevenlabs/scribe-v3')
    // Only a host that keeps no audio and does not train on it, and no sound tags such as "[laughs]" typed as words.
    expect(body.provider).toStrictEqual({ zdr: true, data_collection: 'deny', options: { elevenlabs: { tag_audio_events: false } } })
    expect(body.language).toBe('vi')
    expect(body.input_audio.format).toBe('wav')
    expectBytes(sentBytes(), clip)
  })

  it('sends a whole minute in one call, uncut', async () => {
    const clip = wavFile({ seconds: 60 })
    expect((await fallback()(clip, 'en')).transcript).toBe('words 0')
    expect(calls).toHaveLength(1)
    expectBytes(sentBytes(), clip)
  })

  it('trims nothing: the silence before and after the speech goes up with it', async () => {
    const clip = wavFile({ seconds: 7 })
    clip.fill(0, 44, 44 + 2 * 32_000)
    clip.fill(0, 44 + 5 * 32_000)
    await fallback()(clip, 'vi')
    expectBytes(sentBytes(), clip)
  })

  it('cuts nothing: silence, stereo and 8-bit clips go up as they came', async () => {
    const silent = wavFile({ seconds: 10 })
    silent.fill(0, 44)
    for (const clip of [silent, wavFile({ seconds: 2, channels: 2 }), wavFile({ seconds: 2, bits: 8 })]) {
      calls = []
      expect((await fallback()(clip, 'vi')).outcome).toBe('text')
      expectBytes(sentBytes(), clip)
    }
  })

  it('an answer with no words is empty, with no status', async () => {
    answer = async () => json({ text: ' \n', usage: { seconds: 2 } })
    expect(await fallback()(wavFile({ seconds: 40 }), 'vi')).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
  })

  it('an answer with no letter and no number is empty: noise came back as a lone "。" (#6077)', async () => {
    for (const text of ['。', '...', '?!', '♪', ' - ']) {
      answer = async () => json({ text })
      expect(await fallback()(wavFile({ seconds: 2 }), 'ja'), text).toStrictEqual({ transcript: '', outcome: 'empty', ms: expect.any(Number) })
    }
  })

  it('an answer with a letter or a number is text as it came, its punctuation kept', async () => {
    for (const text of ['42', '3.5', 'はい。', 'OK.']) {
      answer = async () => json({ text })
      expect(await fallback()(wavFile({ seconds: 2 }), 'ja'), text).toStrictEqual({ transcript: text, outcome: 'text', ms: expect.any(Number) })
    }
  })

  describe('an answer in a script outside the language is no words (#5955)', () => {
    const asked = async (text: string, lang: string) => {
      answer = async () => json({ text })
      return fallback()(wavFile({ seconds: 2 }), lang)
    }
    const script = { transcript: '', outcome: 'script', ms: expect.any(Number) }

    it('Thai for vi, and Cyrillic or Thai for ja, is script, with no status and none of its words', async () => {
      expect(await asked('สวัสดีครับ วันนี้อากาศดี', 'vi')).toStrictEqual(script)
      expect(await asked('Привет, как дела?', 'ja')).toStrictEqual(script)
      expect(await asked('สวัสดีครับ', 'ja')).toStrictEqual(script)
    })

    it('Latin words with some Thai letters among them, for vi, is script', async () => {
      expect(await asked('Xin chào bạn ครับ, hôm nay thế nào?', 'vi')).toStrictEqual(script)
    })

    it('Vietnamese with its diacritics, composed or not, is text as it came', async () => {
      const composed = 'Xin chào, tôi muốn kiểm tra dữ liệu.'
      for (const text of [composed, composed.normalize('NFD')]) {
        expect(await asked(text, 'vi')).toStrictEqual({ transcript: text, outcome: 'text', ms: expect.any(Number) })
      }
    })

    it('Japanese kana, kanji, its long vowel mark and Latin, for ja, is text', async () => {
      for (const text of ['コーヒーを飲みたい OK', '人々は３時に来ます。']) {
        expect(await asked(text, 'ja')).toStrictEqual({ transcript: text, outcome: 'text', ms: expect.any(Number) })
      }
    })

    it('Latin text with digits and punctuation is text in every Latin language', async () => {
      for (const lang of ['en', 'es', 'fr', 'it', 'de']) {
        expect((await asked('Größe: 12 €, ¿qué tal? Ça va.', lang)).outcome).toBe('text')
      }
    })

    it('every voice language has its scripts, so a language added there cannot skip the check', () => {
      expect([...FOREIGN_LETTER.keys()].sort()).toEqual([...VOICE_WAV_LANGS].sort())
    })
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

  it('the deadline grows with the clip: past it is timeout, and the call is aborted', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    answer = (index, signal) => { signals.push(signal); return hang(index, signal) }
    let result: unknown
    // 1 s plus 100 ms for each of the clip's 40 s: 5 s.
    void fallback(1_000, 100)(wavFile({ seconds: 40 }), 'vi').then((r) => { result = r })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(result).toBeUndefined()
    expect(signals.map((signal) => signal.aborted)).toEqual([false])
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
  })

  it('the production deadline: 9 s for 10 s of audio, and 90 s, not 125 s, for a 5-minute take (#5723)', async () => {
    vi.useFakeTimers()
    answer = hang
    const production = createFallbackStt({ ...FALLBACK_TARGET, fetch: stubFetch as unknown as typeof fetch })
    for (const [seconds, deadline] of [[10, 9_000], [300, 90_000]] as const) {
      let result: unknown
      void production(wavFile({ seconds }), 'vi').then((r) => { result = r })
      await vi.advanceTimersByTimeAsync(deadline - 1)
      expect(result).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    }
  })

  it('a cap shortens the deadline and never lengthens it (#6077)', async () => {
    vi.useFakeTimers()
    answer = hang
    const production = createFallbackStt({ ...FALLBACK_TARGET, fetch: stubFetch as unknown as typeof fetch })
    // Its own deadline is 90 s for a 5-minute take and 9 s for 10 s of audio.
    for (const [seconds, capMs, deadline] of [[300, 80_000, 80_000], [10, 80_000, 9_000]] as const) {
      let result: unknown
      void production(wavFile({ seconds }), 'vi', capMs).then((r) => { result = r })
      await vi.advanceTimersByTimeAsync(deadline - 1)
      expect(result).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toStrictEqual({ transcript: '', outcome: 'timeout', ms: expect.any(Number) })
    }
  })

  it('a clip whose length cannot be read from its bytes is failed AUDIO, with no call', async () => {
    const mp3 = wavFile()
    mp3.writeUInt16LE(85, 20) // a compressed format inside the WAV
    for (const clip of [Buffer.from('not a wav, only text long enough to pass for a header'), wavFile().subarray(0, 40), mp3]) {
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
